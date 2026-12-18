// Supabase Edge Function: notify-new-job
// Called by the database when a job is cast. Sends a push notification to
// every device of every printer whose machine can print the job.
//
// Safe to call by anyone: it only reads a job id, only announces jobs that are
// open and less than 10 minutes old, and announces each job at most once.
//
// Needs two secrets (Edge Functions -> Secrets): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import webpush from 'npm:web-push@3.6.7';

const APP_URL = 'https://onlybins1.github.io/printcast/';

webpush.setVapidDetails(APP_URL, Deno.env.get('VAPID_PUBLIC_KEY')!, Deno.env.get('VAPID_PRIVATE_KEY')!);

const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } }
);

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  let jobId: number;
  try {
    jobId = Number((await req.json()).job_id);
  } catch {
    return reply({ error: 'Expected {"job_id": number}' }, 400);
  }
  if (!Number.isInteger(jobId)) return reply({ error: 'Expected {"job_id": number}' }, 400);

  // Claim the job for announcing. Only one call can ever win this.
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: job, error } = await db.from('jobs')
    .update({ notified_at: new Date().toISOString() })
    .eq('id', jobId).eq('status', 'open').is('notified_at', null).gte('created_at', tenMinAgo)
    .select('*').maybeSingle();
  if (error) return reply({ error: error.message }, 500);
  if (!job) return reply({ sent: 0, note: 'Job not found, not open, too old, or already announced' });

  // Printers with a machine that fits this job.
  const { data: machines } = await db.from('machines')
    .select('owner_id').contains('materials', [job.material]).gte('bed_mm', job.max_part_mm);
  const owners = [...new Set((machines ?? []).map((m) => m.owner_id))];
  if (!owners.length) return reply({ sent: 0, note: 'No printers fit this job' });

  const { data: subs } = await db.from('push_subscriptions').select('*').in('user_id', owners);

  const pay = '$' + (job.pay_cents / 100).toFixed(job.pay_cents % 100 ? 2 : 0);
  const payload = JSON.stringify({
    title: `New job: ${pay}`,
    body: `${job.name} · ${job.material} · ×${job.qty} · ${job.print_hours} h printing`,
    url: APP_URL,
    tag: `job-${job.id}`,
  });

  let sent = 0;
  const gone: number[] = [];
  await Promise.all((subs ?? []).map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload,
        { TTL: 60 * 60 * 6, urgency: 'high' }
      );
      sent++;
    } catch (e) {
      // 404/410: the device unsubscribed or the browser data was cleared.
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) gone.push(s.id);
      else console.error('push failed', code, (e as Error).message);
    }
  }));
  if (gone.length) await db.from('push_subscriptions').delete().in('id', gone);

  return reply({ sent, devices: subs?.length ?? 0, removed: gone.length });
});

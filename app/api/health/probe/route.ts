import { NextRequest, NextResponse } from 'next/server';
import { CANDIDATE_MODELS, getGeminiPoolHealth } from '@/lib/gemini-key-pool';
import { probeGeminiKeyPool } from '@/lib/gemini-ugc';

export async function GET(req: NextRequest) {
  const host = (req.headers.get('host') || '').toLowerCase();
  const forwardedFor = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const isLoopbackIp =
    !forwardedFor ||
    forwardedFor === '127.0.0.1' ||
    forwardedFor === '::1' ||
    forwardedFor === '::ffff:127.0.0.1';
  const isLoopbackOnly =
    isLoopbackIp && (host.startsWith('127.0.0.1') || host.startsWith('localhost'));

  if (!isLoopbackOnly) {
    return NextResponse.json({ error: 'Loopback access only' }, { status: 403 });
  }

  const slotsParam = req.nextUrl.searchParams.get('slots');
  const slotFilter = slotsParam
    ? slotsParam
        .split(',')
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isInteger(n) && n > 0)
    : undefined;
  const probe = await probeGeminiKeyPool(undefined, slotFilter);
  const refreshedHealth = getGeminiPoolHealth();
  return NextResponse.json({
    status: 'ok',
    ...refreshedHealth,
    models: CANDIDATE_MODELS,
    probe,
  });
}

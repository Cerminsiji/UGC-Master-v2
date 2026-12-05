import { NextResponse } from 'next/server';
import { CANDIDATE_MODELS, getGeminiPoolHealth } from '@/lib/gemini-key-pool';

export async function GET() {
  const poolHealth = getGeminiPoolHealth();
  return NextResponse.json({
    status: 'ok',
    ...poolHealth,
    models: CANDIDATE_MODELS,
  });
}

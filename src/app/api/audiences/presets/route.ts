import { handler, ok } from '@/lib/server/api';
import { PRESET_AUDIENCES } from '@/lib/marketing/rules';
export const runtime = 'nodejs';

export const GET = handler(async () => ok({ presets: PRESET_AUDIENCES }));

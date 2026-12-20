// Zod compiles a faster parser with `new Function` when the page allows it. The admin console's policy never allows
// it (no 'unsafe-eval'), and even the probe is reported as a violation, so the compiled parsers are switched off
// before any schema is built. Import this first, in every module that builds schemas.
import { z } from 'zod';

z.config({ jitless: true });

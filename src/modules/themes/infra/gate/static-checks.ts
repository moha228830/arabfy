// The static checks as one object for the use case (b1..b5, b9, b10).
import type { GateTheme, RenderedPage, StaticChecks } from '../../application/gate/types.ts';
import { checkSchemas } from './check-b4.ts';
import { checkAllowed } from './check-b3.ts';
import { checkLanguageKeys, checkLanguageRender } from './check-b10.ts';
import { checkSizes } from './check-b5.ts';
import { checkExternal } from './check-b9.ts';
import { checkReading } from './check-b2.ts';
import { checkStructure } from './check-b1.ts';
import { sampleStrings } from './sample-text.ts';
import { settingStrings } from './setting-text.ts';

export function createStaticChecks(): StaticChecks {
  return {
    b1: checkStructure,
    b2: checkReading,
    b3: checkAllowed,
    b4: checkSchemas,
    b5: checkSizes,
    b9: checkExternal,
    b10Keys: checkLanguageKeys,
    async b10Render(theme: GateTheme, renders: readonly RenderedPage[]) {
      const queries = renders.flatMap((r) => Object.values(r.target.query));
      // Store data and what the merchant typed into settings are not the theme's text (spec 11.5 b10).
      const merchant = [...queries, ...settingStrings(theme)];
      const [ar, en] = await Promise.all([sampleStrings('ar'), sampleStrings('en')]);
      return checkLanguageRender(renders, { ar: [...ar, ...merchant], en: [...en, ...merchant] });
    },
  };
}

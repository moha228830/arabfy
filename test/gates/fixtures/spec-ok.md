# Tiny spec used by the requirements gate tests

| ID | Test |
| --- | --- |
| AAA-1: first rule | `test/aaa/one.test.ts` |
| AAA-2: second rule | `test/aaa/two.test.ts`، `test/aaa/extra.test.ts` |
| BBB-1: third rule, generated | `test/bbb/one.test.ts`، generated |

| Stage | Built | Exit |
| --- | --- | --- |
| **م0 الأساس** | base | AAA-1 إلى AAA-2 |
| **قرار** | stop | — |
| **م1 التالي** | next | BBB-1، وإعادة AAA-1 من الواجهة |

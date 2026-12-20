// The content security policy of every storefront response (spec 11.3) is written once, in the kernel, beside the
// other headers a store address carries; this is the themes module's door to it.
export { storefrontCsp } from '../../../../kernel/http/storefront-headers.ts';

// Passwords refused because every cracking list tries them first (spec section
// 8). Only entries of 10 characters or more matter: shorter ones are refused by
// the length rule anyway. Compared in lower case with Arabic-Indic digits
// folded to ASCII. This is a floor, not a breach corpus: the length rule and
// argon2id do the rest.
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  '1234567890', '0123456789', '0987654321', '12345678910', '123456789012', '1234567891', '1111111111', '0000000000',
  '1q2w3e4r5t', '1qaz2wsx3e', '1qaz2wsx3edc', 'qwertyuiop', 'asdfghjkl1', 'asdfghjkl', 'qwertyuiop1', 'qwerty1234',
  'qwerty12345', 'qwerty123456', 'qwertyuiop123', 'zxcvbnm123', 'zxcvbnm1234', 'qazwsxedc1', 'qazwsxedcrfv', 'abcdefghij',
  'abcd123456', 'abc1234567', 'abcdef1234', 'abcdefg123', 'password12', 'password123', 'password1234', 'password12345',
  'password123456', 'password1!', 'password01', 'password100', 'passw0rd123', 'p@ssw0rd123', 'p@ssword123', 'p@ssw0rd12',
  'passw0rd1234', 'pass123456', 'pass1234567', 'letmein123', 'letmein1234', 'letmein12345', 'welcome123', 'welcome1234',
  'welcome12345', 'welcome2020', 'welcome2021', 'welcome2022', 'welcome2023', 'welcome2024', 'welcome2025', 'admin12345',
  'admin123456', 'admin1234567', 'administrator', 'administrator1', 'adminadmin', 'adminadmin1', 'iloveyou12', 'iloveyou123',
  'iloveyou1234', 'iloveyou2', 'monkey1234', 'monkey12345', 'dragon1234', 'dragon12345', 'football12', 'football123',
  'football1234', 'baseball12', 'baseball123', 'superman12', 'superman123', 'princess12', 'princess123', 'trustno1234',
  'sunshine12', 'sunshine123', 'whatever123', 'whatever12', 'changeme123', 'changeme12', 'changemenow', 'test123456',
  'test1234567', 'testtest12', 'testing123', 'testing1234', 'default1234', 'secret1234', 'secret12345', 'mypassword',
  'mypassword1', 'mypassword12', 'mypassword123', 'mypass1234', 'yourpassword', 'newpassword', 'newpassword1', 'newpass1234',
  'passwordpassword', 'passwordabc', 'qwertyqwerty', 'asdasdasd1', 'asdasd123456', 'q1w2e3r4t5', 'q1w2e3r4t5y6', 'a1b2c3d4e5',
  'a1b2c3d4e5f6', '123123123123', '1231231231', '123456789a', '123456abcd', '12345abcde', '1234abcd12', '123qweasdzxc',
  '123qwe123qwe', '123qweasd', 'qweasdzxc123', '1qazxsw23edc', 'zaq12wsxcde3', 'abcabcabc1', 'aaaaaaaaaa', '1234554321',
  '9876543210', '147258369', '1472583690', '159753456', '1597534568', '741852963', '7418529630', '963852741', '9638527410',
  'internet123', 'computer123', 'computer12', 'samsung123', 'samsung1234', 'google12345', 'facebook123', 'facebook1234',
  'instagram123', 'whatsapp123', 'whatsapp1234', 'shopify1234', 'shopify123', 'arabfy1234', 'arabfy12345', 'sawiha1234',
  'sawiha12345', 'nobel12345', 'nobel123456', 'mohammed123', 'mohammed1234', 'mohamed123', 'mohamed1234', 'ahmed12345',
  'ahmed123456', 'allah12345', 'allahakbar', 'allahakbar1', 'bismillah1', 'bismillah12', 'مرحبا12345', 'كلمةالسر123',
  'كلمةالمرور', 'كلمةالمرور1', 'كلمةسر12345', 'مرحبامرحبا',
]);

const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const EXTENDED_ARABIC_INDIC = '۰۱۲۳۴۵۶۷۸۹';

/** Folds Arabic-Indic digits to ASCII and lower-cases, so '١٢٣٤٥٦٧٨٩٠' is the list's 1234567890. */
export function foldForCommonList(password: string): string {
  let out = '';
  for (const ch of password.toLowerCase()) {
    const a = ARABIC_INDIC.indexOf(ch);
    const b = EXTENDED_ARABIC_INDIC.indexOf(ch);
    out += a >= 0 ? String(a) : b >= 0 ? String(b) : ch;
  }
  return out;
}

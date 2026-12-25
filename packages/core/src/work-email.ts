/** Mail services that anyone can get an address from, so an address there says nothing about where a person works. */
const FREE = new Set(
  `126.com 139.com 163.com 188.com aim.com alice.it aliyun.com aol.com arcor.de att.net bellsouth.net bigpond.com
  bk.ru bluewin.ch bol.com.br btinternet.com charter.net comcast.net cox.net daum.net disroot.org duck.com
  earthlink.net email.com fastmail.com fastmail.fm foxmail.com free.fr freenet.de frontier.com gmail.com
  googlemail.com hanmail.net hey.com hushmail.com hush.com icloud.com inbox.com inbox.ru juno.com keemail.me
  kolabnow.com laposte.net libero.it list.ru live.com mac.com mail.com mail.ru mailbox.org mailfence.com me.com
  msn.com nate.com naver.com netzero.net o2.pl onet.pl onmail.com op.pl optonline.net optusnet.com.au orange.fr
  outlook.com passport.com pm.me posteo.de posteo.net proton.me protonmail.ch protonmail.com qq.com rambler.ru
  rediffmail.com riseup.net rocketmail.com rogers.com runbox.com sapo.pt sbcglobal.net seznam.cz sfr.fr shaw.ca
  sina.com skynet.be sky.com sohu.com startmail.com sympatico.ca t-online.de talktalk.net telus.net terra.com.br
  tiscali.it tuta.com tuta.io tutamail.com tutanota.com tutanota.de uol.com.br usa.com verizon.net virgilio.it
  virginmedia.com vivaldi.net wanadoo.fr web.de windowslive.com wp.pl xtra.co.nz ya.ru yandex.com yandex.ru yeah.net
  ymail.com zoho.com zohomail.com zoho.eu ziggo.nl
  10minutemail.com discard.email dispostable.com emailondeck.com fakeinbox.com getnada.com grr.la guerrillamail.com
  guerrillamail.net maildrop.cc mailinator.com mailnesia.com mintemail.com mohmal.com mytemp.email sharklasers.com
  spamgourmet.com temp-mail.io temp-mail.org tempmail.com tempmailo.com throwawaymail.com trashmail.com yopmail.com
  yopmail.fr yopmail.net`
    .split(/\s+/)
    .filter(Boolean),
);
/** The same services under other countries' endings, such as yahoo.co.uk and hotmail.fr. */
const FREE_ANYWHERE = /^(aol|gmx|hotmail|live|msn|outlook|yahoo|yandex)\.([a-z]{2,3}|com?\.[a-z]{2})$/;

export const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

export function isWorkEmail(email: string) {
  const parts = domainOf(email).split(".");
  // "mail.gmail.com" is no more of a workplace than "gmail.com".
  return parts.every((_, i) => {
    const domain = parts.slice(i).join(".");
    return !FREE.has(domain) && !FREE_ANYWHERE.test(domain);
  });
}
export const WORK_EMAIL =
  "Use your work email. Addresses from Gmail, Outlook and other personal mail services don't work here.";

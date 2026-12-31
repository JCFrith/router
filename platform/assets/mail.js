// An outreach email as it goes out: the stored text, then the logo, the mailing address and the person's own unsubscribe link.
// The CRM page shows and copies it, api/send.js sends it. One file, so the email on the page is the email that goes out.
// Also the sending limits, which both of them need.
(function (root) {
  var SITE = 'https://tools.413solution.com';
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function footer(address) { return (address || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean).join(' | '); }
  function unsub(token) { return SITE + '/unsubscribe/' + token; }
  function isTest(business) { return /\(test\)/i.test(business); }
  var Mail = {
    footer: footer,
    isTest: isTest,
    // What may still go out on `day`. A new sender climbs slowly, and stops when addresses bounce, so inboxes keep trusting the domain.
    // `sent` is every email that went out: {id, sent_on, reply_kind, business}. `seen` is how many bounces the owner already looked into.
    today: function (sent, day, seen) {
      var l = sent.filter(function (e) { return !isTest(e.business); }).sort(function (x, y) { return x.sent_on < y.sent_on ? 1 : x.sent_on > y.sent_on ? -1 : y.id - x.id; });
      function bounced(a) { return a.filter(function (e) { return e.reply_kind === 'bounced'; }).length; }
      var days = l.length ? (Date.parse(day) - Date.parse(l[l.length - 1].sent_on)) / 864e5 : 0, last = l.slice(0, 20);
      var q = { n: l.filter(function (e) { return e.sent_on === day; }).length, max: days < 7 ? 5 : days < 21 ? 8 : 10, bounced: bounced(l) };
      q.paused = bounced(last) > 1 && q.bounced > seen ? bounced(last) + ' of your last ' + last.length + ' emails bounced.' : '';
      q.why = q.paused ? 'Sending is paused. ' + q.paused : q.n >= q.max ? 'You already sent ' + q.n + ' emails today. That is the limit for now, so send the rest on the next workday.' : null;
      return q;
    },
    text: function (body, address, token) { return (body || '').trim() + '\n\n' + footer(address) + '\nUnsubscribe: ' + unsub(token); },
    // Email apps ignore style sheets, so every style sits on its own tag.
    html: function (body, address, token) {
      return '<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;line-height:1.45">' + esc((body || '').trim()).split(/\n{2,}/).map(function (x) {
          return '<p style="margin:0 0 12pt">' + x.replace(/\n/g, '<br>').replace(/[\w.+-]+@[\w-]+\.[\w.-]*\w/g, '<a href="mailto:$&">$&</a>').replace(/\bwww\.[\w.-]*\w/g, '<a href="https://$&">$&</a>') + '</p>';
        }).join('') +
        '<p style="margin:0 0 20pt"><img src="' + SITE + '/assets/logo-email.png?v=2" width="204" height="46" alt="413 Solution"></p>' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="border-top:1px solid #DDE2E7;padding:12px 0 0;text-align:center;font-size:9pt;line-height:1.6;color:#6B7680">' +
        esc(footer(address)) + '<br><a href="' + esc(unsub(token)) + '" style="color:#6B7680">Unsubscribe</a></td></tr></table></div>';
    },
  };
  if (typeof module === 'object') module.exports = Mail; else root.Mail = Mail;
})(this);

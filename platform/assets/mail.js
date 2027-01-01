// An outreach email as it goes out: the stored text, then the logo, the mailing address and the person's own unsubscribe link.
// The CRM page shows and copies it, lib/outbox.js sends it. One file, so the email on the page is the email that goes out.
// Also the sending limits and how dates move, which both of them need.
(function (root) {
  var SITE = 'https://tools.413solution.com';
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function footer(address) { return (address || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean).join(' | '); }
  function unsub(token) { return SITE + '/unsubscribe/' + token; }
  function lines(x) { return x.replace(/\n/g, '<br>').replace(/[\w.+-]+@[\w-]+\.[\w.-]*\w/g, '<a href="mailto:$&">$&</a>').replace(/\bwww\.[\w.-]*\w/g, '<a href="https://$&">$&</a>'); }
  // The typed signature at the end of a body: name, title, then the rest. A body that ends any other way stays plain text.
  var SIGNATURE = /(?:^|\n+)Respectfully,\n+(.+)\n(.+)((?:\n.+)*)$/;
  function isTest(business) { return /\(test\)/i.test(business); }
  // Weekdays counted 0, 1, 2 and on from a Monday, so dates can move without landing on a weekend.
  var MON = Date.parse('2001-01-01');
  function wd(s) { var n = Math.round((Date.parse(s) - MON) / 864e5); return Math.floor(n / 7) * 5 + Math.min(n % 7, 4); }
  function wday(i) { return new Date(MON + (Math.floor(i / 5) * 7 + i % 5) * 864e5).toISOString().slice(0, 10); }
  var Mail = {
    footer: footer,
    isTest: isTest,
    wd: wd,
    wday: wday,
    // Email `e` went out on `day`, not on the day it was planned for. `l` is every unsent email of that company: returns the
    // later ones with dates moved by as much, so the gaps stay.
    later: function (l, e, day) {
      var n = e.planned_on ? wd(day) - wd(e.planned_on) : 0;
      return !n ? [] : l.filter(function (x) { return x.planned_on && x.planned_on >= e.planned_on && !(x.contact_id === e.contact_id && x.step === e.step); })
        .map(function (x) { return { contact_id: x.contact_id, step: x.step, planned_on: wday(wd(x.planned_on) + n) }; });
    },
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
    // Email apps ignore style sheets, so every style sits on its own tag. Font, sizes and colors are those of the owner's Outlook signature.
    html: function (body, address, token) {
      var text = esc((body || '').trim()), s = SIGNATURE.exec(text);
      return '<div style="font-family:Helvetica,Arial,sans-serif;font-size:12pt;line-height:1.45">' + (s ? text.slice(0, s.index) : text).split(/\n{2,}/).map(function (x) {
          return '<p style="margin:0 0 12pt">' + lines(x) + '</p>';
        }).join('') +
        (s ? '<p style="margin:0 0 12pt;font-size:9pt;line-height:1.6"><span style="font-size:12pt">Respectfully,</span><br><b><i style="font-size:18pt;line-height:1.15;color:#0071C6">' + s[1] +
          '</i></b><br><b style="font-size:11pt;color:#6B6B6B">' + lines(s[2]) + '</b>' + lines(s[3]) + '</p>' : '') +
        '<p style="margin:0 0 20pt"><img src="' + SITE + '/assets/logo-email.png?v=2" width="204" height="46" alt="413 Solution"></p>' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="border-top:1px solid #DDE2E7;padding:12px 0 0;text-align:center;font-size:9pt;line-height:1.6;color:#6B7680">' +
        esc(footer(address)) + '<br><a href="' + esc(unsub(token)) + '" style="color:#6B7680">Unsubscribe</a></td></tr></table></div>';
    },
  };
  if (typeof module === 'object') module.exports = Mail; else root.Mail = Mail;
})(this);

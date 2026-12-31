// An outreach email as it goes out: the stored text, then the logo, the mailing address and the person's own unsubscribe link.
// The CRM page shows and copies it, api/send.js sends it. One file, so the email on the page is the email that goes out.
(function (root) {
  var SITE = 'https://tools.413solution.com';
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function footer(address) { return (address || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean).join(' | '); }
  function unsub(token) { return SITE + '/unsubscribe/' + token; }
  var Mail = {
    footer: footer,
    text: function (body, address, token) { return (body || '').trim() + '\n\n' + footer(address) + '\nUnsubscribe: ' + unsub(token); },
    // Email apps ignore style sheets, so every style sits on its own tag.
    html: function (body, address, token) {
      return '<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;line-height:1.45">' + esc((body || '').trim()).split(/\n{2,}/).map(function (x) {
          return '<p style="margin:0 0 12pt">' + x.replace(/\n/g, '<br>').replace(/[\w.+-]+@[\w-]+\.[\w.-]*\w/g, '<a href="mailto:$&">$&</a>').replace(/\bwww\.[\w.-]*\w/g, '<a href="https://$&">$&</a>') + '</p>';
        }).join('') +
        '<p style="margin:0 0 20pt"><img src="' + SITE + '/assets/logo-email.png" width="204" height="46" alt="413 Solution"></p>' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="border-top:1px solid #DDE2E7;padding:12px 0 0;text-align:center;font-size:9pt;line-height:1.6;color:#6B7680">' +
        esc(footer(address)) + '<br><a href="' + esc(unsub(token)) + '" style="color:#6B7680">Unsubscribe</a></td></tr></table></div>';
    },
  };
  if (typeof module === 'object') module.exports = Mail; else root.Mail = Mail;
})(this);

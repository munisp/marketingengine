<#macro emailLayout>
<!DOCTYPE html>
<html lang="${locale.language}" dir="${(ltr)?then('ltr','rtl')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<style>
  .me-body p { margin: 0 0 16px; }
  .me-body a { display: inline-block; background: #25e4d1; color: #0b0c0c !important; text-decoration: none; font-family: Consolas, "SFMono-Regular", monospace; font-size: 14px; font-weight: 600; letter-spacing: .03em; padding: 13px 22px; border-radius: 4px; }
</style>
</head>
<body style="margin:0;padding:0;background:#eceeed;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eceeed;padding:32px 12px;">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:6px;overflow:hidden;">
    <tr><td style="background:#151617;padding:22px 32px;border-bottom:3px solid #25e4d1;">
      <span style="font-family:Consolas,'SFMono-Regular',monospace;font-size:13px;font-weight:600;letter-spacing:.14em;color:#f2f2ec;">
        <span style="color:#25e4d1;">&#9646;&#9646;&#9646;</span>&nbsp; MARKETING ENGINE
      </span>
    </td></tr>
    <tr><td class="me-body" style="padding:32px;font-family:-apple-system,'Segoe UI',Inter,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1b1d1e;">
      <#nested>
    </td></tr>
    <tr><td style="padding:18px 32px;border-top:1px solid #e3e5e4;font-family:-apple-system,'Segoe UI',Inter,Arial,sans-serif;font-size:12px;line-height:1.5;color:#69716f;">
      Marketing Engine by 54link &middot; marketing.newfire.app<br>
      You got this email because someone used this address on Marketing Engine.
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>
</#macro>

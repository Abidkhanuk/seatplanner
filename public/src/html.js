// Text from outside this app — MIS names, room and subject names, the
// school's sheets — is built into markup with template strings and innerHTML.
// Every such value goes through esc(), in element content AND in attributes,
// so a name containing < & " or ' shows as itself and can never become markup.
// Values the app defines itself (band letters, fixed labels, numbers) don't
// need it.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

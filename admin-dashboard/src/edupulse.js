// EduPulse opens this site with a one-time sign-in ticket after the # in the
// address (never sent to any server by the browser). It is read once, before
// anything draws, and removed from the address bar and history straight away.
const match = window.location.hash.match(/^#edupulse=([\w.-]+)$/);
export const edupulseTicket = match ? match[1] : null;
if (match) window.history.replaceState(null, '', window.location.pathname + window.location.search);

let request = null;
/** Sends the ticket once, however many times the page draws. */
export const redeemTicket = (post) => {
  if (!request) request = post(edupulseTicket);
  return request;
};

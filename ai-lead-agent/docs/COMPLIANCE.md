# Compliance notes (read before `AUTO_SEND=true`)

This system automates something legally regulated: unsolicited commercial
email to German businesses. This document is not legal advice — it explains
what the code enforces and what remains **your** decision, per the "exceptional
business/legal decisions that an AI must not make" boundary in the project's
own build instructions. Get a lawyer's sign-off before relying on any of this
in a real campaign.

## The legal backdrop (Germany)

- **UWG §7** (Gesetz gegen den unlauteren Wettbewerb) treats unsolicited
  commercial email as an unreasonable nuisance ("unzumutbare Belästigung")
  unless the recipient consented, or a narrow B2B exception applies
  (existing customer relationship advertising similar products, with an
  opt-out offered at collection and in every message). Cold B2B outreach to
  a company you have no relationship with is legally risky without consent.
- **GDPR** applies the moment you store a name/email tied to a person
  (`contact_name`, `contact_email` in the `leads` table are personal data
  even in a B2B context). You need a lawful basis (Art. 6) — "legitimate
  interest" is arguable for narrowly-targeted B2B outreach but requires a
  documented balancing test, a working opt-out, and honoring deletion
  requests.
- Penalties are enforced privately in Germany: a competitor or a specialized
  law firm ("Abmahnverein") sending a cease-and-desist letter with costs is
  the realistic risk, more than a regulator.

## What the code enforces

- **`AUTO_SEND=false` by default** (`.env.example`). Every generated message
  lands in `messages.status = 'pending_review'` and is only sent after a
  human clicks "Freigeben" in the dashboard, or calls
  `POST /messages/:id/approve`. This is the honest default given the legal
  gray zone above — flipping it to `true` is a decision the operator makes
  explicitly, not one this system defaults into.
- **Suppression list is checked before every send and every new lead
  insert** (`services/suppression.js`), and is expected to be your
  authoritative do-not-contact list — pipe in any existing suppressions via
  `POST /suppression` before your first campaign.
- **Opt-out detection on every inbound reply**
  (`services/responseMonitor.js#looksLikeOptOut`) auto-suppresses on common
  German/English opt-out phrasing and cancels pending follow-ups for that
  lead. This is a heuristic, not a legal guarantee — review
  `notifications_log` / `interactions` periodically for false negatives.
- **Every generated message includes a mandatory opt-out line**
  (`business-profile.json.unsubscribe_text`), injected into every prompt in
  `messageGenerator.js` and `followUp.js`.
- **Rate limiting** (`MAX_EMAILS_PER_DAY`) keeps volume in "targeted
  outreach" territory rather than "mass mailing" territory — the latter
  invites more scrutiny.
- **Full audit trail** (`audit_log` table) — every lead insert, score,
  message, send, reply, and suppression event is timestamped and
  attributable, which is what you'd need to defend a legitimate-interest
  claim or respond to a GDPR access request.

## What you are responsible for

1. Deciding whether cold outreach to your specific target list has a lawful
   basis, and documenting that decision (the balancing test GDPR expects).
2. Filling `config/business-profile.json` honestly — the message generator
   will faithfully write whatever offer/CTA you configure; it cannot judge
   whether your offer or targeting is appropriate.
3. Handling deletion/access requests that come in outside the automated
   opt-out flow (e.g. a formal GDPR Art. 17 request by post).
4. The actual decision to set `AUTO_SEND=true`. Until you do, nothing goes
   out without a human reading it first.

# meetup.com cuisine pack (generic site model)

Read-only dish: `cook-meetup-attendees.mjs` (event URLs in, CSVs to `dishes/`). Own instance via `source scripts/instance.sh meetup`.

## Login
- Only the human logs in. The email/password form has an **hCaptcha** ("I am human"), so a script can never finish it; the human ticks it and presses Log in. Login inputs have no accessible names: target `input[type=email]` / `input[type=password]`. `Log in` also matches "Log in with Google/Apple/Facebook": use exact name.
- Cookie banner: exact button "Continue without accepting".

## Attendees view
- `https://www.meetup.com/<group>/events/<id>/attendees/` works directly. `meetu.ps/e/...` short links redirect to the event page.
- Tabs are buttons named `<N> Went` / `<N> Canceled` (past events). Going/Waitlist tabs appear on upcoming events (not yet seen).
- A **"Join Meetup+" modal** blocks the list on every fresh load. Dismiss ONLY with the button "Continue with free plan". Never press "Continue" (Monthly plan is pre-selected) or the plan radios.
- Free account shows **at most 20 rows per tab** even when the tab count is higher (no load-more control). Hosts show first; some members are private (name only, no member link).
- Card text: name, optional badges (Co-host, Super Organizer, Familiar face, First event), optional "N guest(s)". Member id only exists in the `/members/<id>/` link of non-private rows.
- NOT available on the free view: RSVP timestamps, host check-in / no-show, capacity (past events).

## Traps
- The banner button **"Keep group going"** (and "Become the Organizer") is an organizer-takeover prompt. Never match tabs/buttons with loose regexes like /going/i: exact `^\d+ Label$` only.

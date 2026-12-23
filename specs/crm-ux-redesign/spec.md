# CRM UX redesign: fewer steps in the daily work

Presentation only. No change to calculations, permissions, API calls that
write, schema, analytics or integrations. Prototype for review, checked with
synthetic data.

## Audit (base `b709a862`, phone 390 px and desktop 1440 px)

| Where | Problem | Change |
| --- | --- | --- |
| Any screen | A client is three steps away: Clients, search field, row | Quick find in the top bar and Ctrl/⌘ K, by name, phone or section |
| Phone header | Two rows, the brand instead of the page name | One 60 px row: page, artist, search, account |
| Today | The next client sits below the whole attention list | Next booking first; list narrowed by Clients, Bookings, Money; each row names its step |
| Inbox, desktop | Open, back, open, back for every reply | List stays beside the conversation from 1180 px, with its filters and scroll |
| Inbox row | A hollow ring means "waiting", a filled dot "unread" | "Needs reply" in words; the dot is only unread |
| Conversation, desktop | The header scrolled under the app bar | It sticks below it |
| Calendar | Booking starts below the month and the day | "New booking" button, focus on the first question; the day beside the month from 1240 px |
| Booking row | Client, facts and six equal buttons in one stack | Time, client, quiet facts; Confirm is primary, Cancel stands apart |
| Projects | Every state is the same grey pill | Deposit has a colour; filters All, Active, Deposit requested |
| Payments | Classes `panel`, `list-row`, `button-row`, `primary-button`, `field` had no styles: bare markup | Amount and state first, one primary action per payment, incoming beside requests on desktop |

## Visual relation to the public site

Black ground, warm white text, one cold accent, Inter, hairlines instead of
nested cards, pill buttons. Inter is served from the CRM's own origin (OFL,
licence next to the files), as its CSP requires.

## Must hold

- Every existing action and its accessible name remain. The one renamed
  heading is "Appointment from notification", now "Appointment": the page is
  also opened from Today and the calendar.
- Text contrast at least 4.5:1, touch targets 44 px on phones, no horizontal
  overflow from 320 px.
- Resizing the window never remounts a conversation with a typed reply.

## Second pass (2026-12)

The first pass put things in the right order. This one gives them scale, density
and movement, taking its look from the public site (black, large tight headlines,
white pills, large radii) and its interactions from OpenUI.

- **Today** opens with the next client as the headline, a countdown, and the day
  as one line: length is duration, overlaps take a second lane, the rule is now.
  Everything about one client is gathered where the first of it stood, matched on
  the record id. A follow-up keeps its own title.
- **Today, third pass.** One block per client, matched on the client id and titled
  with the client record's name (a row's own subject stays in the row): the most urgent matter with its
  step, the rest (and dismissing) one tap away; five clients before "Show more";
  one filled button. Today's and the week's bookings are one line each until
  opened, since they hold attendance and artist that the day line does not. The
  activity feed is left to its own section.
- **Project, client card, enquiries.** Cancel and no-show ask first everywhere
  they are offered. A project session shows one step, the rest under "more". A
  client's next action names its booking's date; empty facts are left out. On a
  phone the facts sit two to a row and the enquiry filters are shorter.
- **Calendar.** On a phone a month is seven round days with dots for the state of
  each booking, so the chosen day starts on the first screen. Swiping changes the
  month; the buttons do the same and now keep focus, because the toolbar and a
  started booking stay while the next month loads. No day is drawn until it has.
- **Booking actions.** One step stays visible (Confirm, or Mark completed once the
  visit has begun) with Reschedule. The rest open from "More actions": a sheet on
  a phone, a menu at the button on a wide screen. Names and calls are unchanged.
  Cancel and Mark no-show ask first, in the CRM's shared dialog, since the
  server lets neither booking back.
- **Clients and projects** are columns on a wide screen, two lines on a phone. The
  "first seen" and "updated" dates are left to the record on a phone.
- **Client, project and booking pages** open with the name at headline size.

### OpenUI references read (`21ar/open-ui` at `e12565d`)

| Code | Observed there | Used here |
|---|---|---|
| 1379141033 Linear issue actions | secondary actions in a sheet, focus kept and returned | More actions |
| 1622896589 Slack channel options | options card names what it belongs to | client and time heading the sheet |
| 1597364899 Fold calendar tabs | sliding segment, swipe beside buttons | Month / Week / Day thumb, month swipe |
| 1522334663 uCal time scales | short drag cancels, flick commits; now as a line | swipe thresholds, the day line |
| 1637014975 Apple Calendar morph, 1815092257 Timepage day | one anchor from list to detail | month above its day |
| 1281036628 Slack swipe to read | swipe marks as read | read, not used: it would change unread state by gesture |

Only the written notes and two poster frames were studied, not the recordings.
Thresholds, timing, colours and layout are our own choices.

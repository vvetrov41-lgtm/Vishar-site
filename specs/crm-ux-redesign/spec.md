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

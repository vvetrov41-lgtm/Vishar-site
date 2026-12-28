# WhatsApp templates with a personal link: proposal only

Not submitted to Meta, not registered in code, not active.

Current templates have the shared address inside the approved text or button, so they cannot serve
the new cohort. They stay as they are for earlier clients. New identities are needed, one for each:

| Purpose | Now for a new booking |
| --- | --- |
| Tattoo booking card, with and without the cash wording | `delivery_unavailable` |
| In-person consultation card with a private guide | `delivery_unavailable` |
| 24h reminder | Email fallback |
| In-person consultation reminder with a private guide | Email fallback |

Text and other buttons are copied from the approved version. Only the arrival button changes:

```json
{
  "type": "URL",
  "text": "Arrival guide",
  "url": "https://booking.vishartattoo.com/appointments/arrival/{{1}}",
  "example": ["https://booking.vishartattoo.com/appointments/arrival/<64 zeros>"]
}
```

A URL button takes one variable at the end of the address
([Meta, template components](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components)).
At send time the button parameter is the bare token, not the whole address.

Before activation:

- [ ] Owner approves the exact text; Meta approves each identity for each artist's account.
- [ ] Code: the token goes to the provider only and is never stored in a payload, log or readback.
      Today payloads are stored, so this needs its own review.
- [ ] The guard's allow-list gains only the approved identities.
- [ ] Its own activation gate with a fresh provider status check.

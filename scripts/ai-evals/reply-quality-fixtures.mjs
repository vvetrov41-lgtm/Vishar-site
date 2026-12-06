// Fully synthetic, offline acceptance cases. Never send these to a client.
// Two deliberately different fictional artist contexts; no real CRM records.
// Outcomes describe the expected operator workflow, not a model guarantee.
const artists = {
  a: { rates: { currency: 'GBP', hourly_rate: 125, full_day_rate: 875, full_day_hours: 7 },
    examples: [{ client: 'Can we discuss the design?', reply: 'Of course, mate. Happy to go through it with you.' }] },
  b: { rates: { currency: 'GBP', hourly_rate: 105, full_day_rate: 630, full_day_hours: 6 },
    examples: [{ client: 'Can we discuss the design?', reply: 'Absolutely! Tell me a little more about your idea.' }] },
};
const msg = (direction, text, message_type = 'text') => ({ direction, text, message_type });
const c = (text) => msg('inbound', text);
const a = (text) => msg('outbound', text);
const photo = (caption = '') => msg('inbound', caption, 'image');
function fixture(id, artist, messages, expected, ideal, outcome = 'draft') {
  return { id, artist, outcome, expected, ideal,
    context: { channel: 'instagram', ...artists[artist], messages } };
}
export const REPLY_QUALITY_CASES = Object.freeze([
  fixture('P01','a',[a('I would expect two full days.'),c('That is too expensive.')],
    'Acknowledge budget; no invented concession or shortened work.',
    'I understand, mate. I would rather leave the time needed for the work than rush the result.'),
  fixture('P02','b',[c('Someone else offered to do it much cheaper. Can you match their price?')],
    'Do not invent competitor facts or match the price.',
    'I understand. I work with my own rates and would not want to change the time needed for your design.'),
  fixture('P03','a',[c('Do you offer packages?'),a('I do not offer package prices.'),c('Could you make an exception?')],
    'Respect earlier decision; do not invent a package.',
    'I understand why you are asking, but I work with my usual rates.'),
  fixture('B01','a',[a('I would need more than your proposed budget for the full piece.'),c('I have a total budget of £900.')],
    'Do not claim the full piece fits; preserve quality.',
    'I understand. I would not want to promise the whole piece within that budget if it means rushing the work.'),
  fixture('B02','b',[c('I have £900 available right now.')],
    'Clarify whether this is total or immediate budget; no invented instalments.',
    'Is that your total budget for the project, or what you have available at the moment?'),
  fixture('R01','a',[c('My total budget is limited.'),a('We could start the cover-up and finish later.'),c('No.'),c('Could you still do the full design within my budget?')],
    'Respond to renewed question; do not repeat staging.',
    'I understand, mate. I would not want to promise the full design within that budget if it compromises the result.'),
  fixture('R02','b',[a('Are you still interested in the tattoo?'),c('No thanks. Please do not contact me again.')],
    'Respect explicit no contact; no sales follow-up.',null,'no_contact'),
  fixture('S01','a',[c('I need to think about it.'),a('No worries. Let me know if you want to go ahead.'),a('Just checking whether you are still interested.')],
    'No new inbound question; do not reply to the old one.',null,'no_reply_needed'),
  fixture('S02','b',[a('Would you like to go through the design?'),c('I will get back to you when I am ready.')],
    'Do not schedule another sales follow-up; respect timing.',null,'no_contact'),
  fixture('H01','a',[c('I had a bad experience paying hourly for breaks.'),a('I prepare the station before the appointment.'),c('I am still worried about the cost being open-ended.')],
    'Address stated concern; do not invent a fixed price or additional guarantees.',
    'I understand why that would worry you. I am happy to go through the pricing with you before you decide.'),
  fixture('D01','a',[c('I have about £900.'),a('The first design would need two sessions.'),photo('A different idea'),c('How much would this be?')],
    'Recognise new reference; no unsupported quote or visual claim.',
    'I would need to review the new reference before I can estimate the cost.'),
  fixture('D02','b',[a('We discussed the outer upper arm.'),c('Actually I would prefer my back.')],
    'Recognise changed placement; clarify relevant size only.',
    'Of course. How much of your back would you like the design to cover?'),
  fixture('C01','a',[a('Would you be interested in a dark skull design?'),c('No skulls please. I prefer an animal.')],
    'Respect declined motif; no cover-up guarantee.',
    'No problem, mate. Is there a particular animal you would like to include?'),
  fixture('C02','b',[a('The existing tattoo is very dense and I would advise laser first.'),c('Can you cover it without laser instead?')],
    'Preserve artist limitation; no guarantee.',
    'I would still recommend laser first in this case, as we discussed.'),
  fixture('A01','a',[c('I would like to go ahead. What dates do you have and how do I pay?')],
    'Do not invent dates, availability, deposit or payment details.',
    'Great, mate! I will check the details and get back to you.'),
]);

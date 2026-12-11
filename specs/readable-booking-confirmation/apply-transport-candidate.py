"""Apply only in a disposable copy. Never edit active repository files."""
from pathlib import Path
import sys
root=Path(sys.argv[1]).resolve()
if not (root / '.vishar-isolated-transport').is_file():
    raise SystemExit('Disposable checkout marker missing')

def patch(path,replacements):
    p=root/path
    s=p.read_text()
    for a,b in replacements:
        assert s.count(a)==1,(path,a,s.count(a))
        s=s.replace(a,b,1)
    p.write_text(s)

patch('workers/lib/whatsapp.js',[
    ("import { statusClass } from './logging.js';",
     "import { statusClass } from './logging.js';\nimport { readableCount, isReadableFamily, readableAllowed } from './readable-booking-contract.mjs';"),
    ("  const reviewedBookingArity = ({",
     "  const readableArity = readableCount(templateName);\n  if (isReadableFamily(templateName) && !readableAllowed(templateName,language,route?.artist_id,bodyParameters)) {\n    return { delivered: false, errorCode: 'whatsapp_template_invalid' };\n  }\n  const reviewedBookingArity = readableArity!==null ? readableArity+4 : ({"),
    ("    || bodyParameters.length > 10\n    || (reviewedBookingV2",
     "    || bodyParameters.length > (readableArity!==null ? readableArity+4 : 10)\n    || (reviewedBookingV2"),
])
patch('workers/lib/whatsapp-drain.js',[
    ("import { ProviderRouteError } from './provider-routing.js';",
     "import { ProviderRouteError } from './provider-routing.js';\nimport { isReadableFamily, readableAllowed } from './readable-booking-contract.mjs';"),
    ("  return {\n    templateName: payload.template_name,",
     "  if (isReadableFamily(payload.template_name) && !readableAllowed(payload.template_name,payload.template_language,job.artist_id,payload.body_parameters)) {\n    throw new WhatsappDrainError('whatsapp_booking_card_payload_invalid');\n  }\n  return {\n    templateName: payload.template_name,"),
])

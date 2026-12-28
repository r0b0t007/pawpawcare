# PawPawCare Mobile QA Brief

You are testing **PawPawCare**, a pet care companion app connected to a local
ephemeral test server pre-seeded with two pets:
- **Milo** (Golden Retriever, dog): overdue *Rabies Booster* vaccination,
  upcoming *DHPP Annual*, completed *Bordetella*, active *Heartgard Plus*
  medication, 3 weight logs, daily morning walk activity, favorite food, vet
  expense, *Sunny Paws Vet Clinic* + upcoming appointment, care profile, and a
  recurring daily reminder.
- **Luna** (Domestic Shorthair, cat): upcoming *FVRCP Annual* vaccination,
  weight log, evening play activity, and favorite food.

## Controls

Android (`PLATFORM=android`)
- See the screen: `python3 scripts/android/screen.py results/<persona> <NN>`
- Tap: `adb shell input tap X Y`
- Type: `python3 scripts/android/type.py "text"` (tap the field first)
- Swipe / scroll: `adb shell input swipe X1 Y1 X2 Y2 300`
- Back: `adb shell input keyevent 4`
- Enter / submit: `adb shell input keyevent 66`

iOS (`PLATFORM=ios`)
- See the screen: `python3 scripts/ios/screen.py results/<persona> <NN>` (coordinates are in points)
- Gestures: `bash scripts/ios/gesture.sh tap X Y | scroll down|up | swipe X1 Y1 X2 Y2 | back | enter`
- Type: `python3 scripts/ios/type.py "text"` (tap the field first)

Web (`PLATFORM=web`)
- See the screen: `python3 scripts/web/screen.py results/<persona> <NN>`
- Gestures: `bash scripts/web/gesture.sh tap X Y | scroll down|up | swipe X1 Y1 X2 Y2 | back | enter | reload`
- Type: `python3 scripts/web/type.py "text"`

## Rules
- Take a screenshot after EVERY action and inspect it before choosing the next
  action. Number them in order (`01`, `02`, `03`, ...).
- Never clear app data, uninstall, or log out unless specifically testing auth.
- Never write any credentials from `test_account.md` into your report.
- A blocked step or broken picker is a finding, not the end of the session: note
  it, try up to 3 alternative paths (scroll, close modal, navigate back, switch
  tab), and keep exploring the rest of the app.
- Budget: ~25–35 meaningful actions, then write both final report files.
- Write ONLY inside `results/<persona>/`.

## What to test on PawPawCare
1. **Dashboard**: Confirm Milo and Luna render cleanly, overdue *Rabies Booster*
   alert is legible, pull-to-refresh works, and tapping an upcoming/overdue
   health item opens the right screen or reschedule sheet.
2. **Health Hub & Date Pickers**: Open Health / Vaccinations, test rescheduling
   Milo's overdue *Rabies Booster* (verify the date picker stays open until
   confirmed, especially on iOS!), check Medications and Reminders, and switch
   pet filter between Milo and Luna.
3. **Pet Profile & Edit Pet**: Open Milo's profile, check the weight sparkline
   and care sections, open **Edit Pet**, change a safe field (such as color or
   weight), save, and confirm the updated value persists.
4. **Community & Profile**: Browse the Community tabs/groups, open Profile
   settings, and verify the language matches your persona's `locale`.
5. **Layout, Localization & Accessibility**:
   - On `fr-FR` and `es-ES` personas: flag any untranslated English UI strings,
     clipped buttons, wrapped tab labels, or unlocalized dates (user data like
     pet names "Milo"/"Luna" and seeded notes stay as entered).
   - At large / 200% text sizes: flag cut-off text, clipped modal buttons,
     inputs hidden behind the keyboard, or overlapping chips/headers.
   - When `screen.py` reports an `accessibility check` warning (unlabeled
     controls or small touch targets), verify on the screenshot and report each
     kind once with the screen numbers.

## Final report
Write BOTH files with the Write tool:
1. `results/<persona>/report.md`
   - 5-line summary naming the device, OS, locale, and text scale.
   - Issues, most severe first. For each: screenshot number(s), steps to
     reproduce, actual result, expected result, severity (`blocker` / `major` /
     `minor` / `cosmetic`).
   - Device/locale/text-scale layout notes.
   - Persona verdict in their own voice: would they keep PawPawCare? Score `/10`.
2. `results/<persona>/findings.json`
   ```json
   {
     "score": 8,
     "issues": [
       {
         "title": "Short issue summary",
         "severity": "major",
         "screen": "Vaccination Tracker",
         "screens": ["07", "08"]
       }
     ]
   }
   ```

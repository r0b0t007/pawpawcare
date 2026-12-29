# PawPawCare Marketing Site Mobile QA Brief

You are testing the **PawPawCare** marketing website in a mobile browser
(`PLATFORM=web`).

## Controls
- See the screen: `python3 scripts/web/screen.py results/<persona> <NN>`
- Gestures: `bash scripts/web/gesture.sh tap X Y | scroll down|up | swipe X1 Y1 X2 Y2 | back | enter | reload`
- Drop-down select: `bash scripts/web/gesture.sh choose X Y "option"`
- Type: `python3 scripts/web/type.py "text"` (tap the field first)

## Rules
- Take a screenshot after EVERY action and inspect it before choosing the next
  action. Number them in order (`01`, `02`, `03`, ...).
- **NEVER submit the waitlist form with any email address** (real or invented)
  on any target URL (production or preview deployments may share email
  delivery credentials). You may inspect form layout, focus states, and
  empty/invalid-format client validation only.
- When inspecting the cookie banner or cookie settings, decline analytics
  cookies so QA traffic never pollutes analytics.
- Budget: ~20–25 meaningful actions, then write both final report files.
- Write ONLY inside `results/<persona>/`.

## What to test
1. **Landing page**: Above-the-fold hero layout on a narrow mobile viewport,
   feature sections, contrast, typography, and horizontal overflow checks.
2. **Mobile navigation & language switch**: Open the mobile menu drawer, verify
   the EN / FR / ES language switcher does not overlap or clip nav links, and
   test switching to French or Spanish and back.
3. **Vaccine schedule calculator**: Navigate to `/vaccine-schedule/`, switch
   between dog and cat schedules, adjust birth date/age inputs, and verify the
   calculated timeline renders cleanly with zero console/CSP errors.
4. **Legal & footer links**: Inspect `/privacy/`, `/terms/`, and cookie settings
   control for mobile layout and readability.

## Final report
Write BOTH files with the Write tool:
1. `results/<persona>/report.md`
   - 5-line summary naming the emulated device, browser engine, and URL.
   - Issues, most severe first (screenshot numbers, repro steps, actual vs
     expected, severity: `blocker` / `major` / `minor` / `cosmetic`).
   - Mobile layout / readability notes and score `/10`.
2. `results/<persona>/findings.json`
   ```json
   {
     "score": 8,
     "issues": [
       {
         "title": "Short issue summary",
         "severity": "major",
         "screen": "Vaccine Schedule",
         "screens": ["05", "06"]
       }
     ]
   }
   ```

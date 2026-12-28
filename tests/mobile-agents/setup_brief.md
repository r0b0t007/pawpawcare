# Pre-run setup: sign into the seeded PawPawCare E2E account

Move the open PawPawCare app past the Welcome and Login screens so the QA
tester's `01.png` starts directly on the signed-in Dashboard showing the seeded
pets (**Milo** and **Luna**). Do not evaluate UX or write any report.

## Controller (one command per call, full script path as given in your prompt)
Every action command prints the updated visible UI elements (`centre=(X,Y)` and
`bounds=(x,y,w,h)`):
- Inspect current screen once at start:
  `python3 scripts/setup_ctl.py --platform <android|ios> inspect`
- Tap at `(X, Y)`:
  `python3 scripts/setup_ctl.py --platform <android|ios> tap X Y`
- Tap a field at `(X, Y)` and type text in one call:
  `python3 scripts/setup_ctl.py --platform <android|ios> tap-type X Y "text"`
- Type into the focused field:
  `python3 scripts/setup_ctl.py --platform <android|ios> type "text"`
- Scroll, navigate or wait:
  `python3 scripts/setup_ctl.py --platform <android|ios> scroll down` (or `scroll up` | `back` | `dismiss-sheet` | `enter` | `wait 2`)
- Hand off as soon as the Dashboard is open and unobstructed:
  `python3 scripts/setup_ctl.py --platform <android|ios> done "Dashboard"`
- Stop if blocked after 4 distinct attempts:
  `python3 scripts/setup_ctl.py --platform <android|ios> blocked "short reason"`

## Steps
1. Run `inspect` to read the first screen.
2. Dismiss any system permission prompt if one appears.
3. On the **Welcome** screen, tap the returning-user sign-in link at the bottom
   (`scroll down` first if large text pushed it below the fold):
   - English: `I already have an account`
   - French: `J'ai déjà un compte`
   - Spanish: `Ya tengo una cuenta`
4. On the **Login** screen, read `test_account.md` and enter the e-mail and
   password using `tap-type`, then tap the primary submit button (`scroll down`
   if hidden by the keyboard or large text):
   - English: `Log in`
   - French: `Se connecter`
   - Spanish: `Iniciar sesión`
5. Wait up to 3 seconds (`wait 2`) for the **Dashboard** to load Milo and Luna.
   Dismiss any transient banner or modal if one blocks the dashboard.
6. As soon as Milo and Luna are visible on the Dashboard, call `done "Dashboard"`
   and stop immediately.

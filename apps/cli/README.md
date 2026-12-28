# palouse

Send code that isn't on GitHub to [Palouse](https://github.com/StudioPalouse/palouse), to scan it for leaked secrets, unsafe code and packages with known flaws.

You need Node 22.13 or later, git, and an account on a Palouse. Add the app there first, and make a token that can read and write on your account page.

```bash
npx palouse login
npx palouse push --app "Invoice matcher" ~/Downloads/invoice-matcher
```

It follows `.gitignore`, never sends `.env` files, and shows what it will send before it asks. Add `--list` to see every file and send nothing. Then it waits for the scan and lists what's open.

If you run Palouse yourself, sign in with `--url https://palouse.your-company.com`.

In a script, set `PALOUSE_TOKEN`, and `PALOUSE_URL` if you run your own, and add `--yes`. It exits with 0 when the scan finished, 1 when the scan failed, and 2 when it didn't get that far. Findings don't change the exit code.

# sky-feed

One small public file of rocket launch times and satellite orbit data, rebuilt every half hour. The Night sky part of the Sky Buddy weather app reads it to show coming launches, new satellites and fresh Space Station times.

## What is here

- `docs/v1/sky-feed.json`: the file. It is served at https://libra10101.github.io/sky-feed/v1/sky-feed.json
- `docs/v1/job-state.json`: the job's own notes: what it asked, when, and whether its last run failed.
- `scripts/sky-feed/`: the job that builds the file. Plain Node, no dependencies.
- `scripts/lib/validateOmm.js`: the check every Space Station record must pass.

## Whose data it carries

- Orbit data comes from CelesTrak (celestrak.org). For new Starlink launches it is built from state vectors that SpaceX provides.
- Launch times come from The Space Devs' Launch Library 2 (thespacedevs.com).

The job asks Launch Library once a run. It asks no CelesTrak address more than once in two hours, and after any refusal from CelesTrak it asks nothing more for 24 hours.

## What it does not hold

No secret, no account and nothing about any person or device. The app downloads the file and adds nothing of its own to the request.

Published by Libraworks. The job's code is copied here from the app's own repository, where it is built and tested.

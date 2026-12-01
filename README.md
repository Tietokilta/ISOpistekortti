# ISOpistekortti

## Contributing
The repo's `main` branch is protected and contributions should be made to
other branches, preferably to feature branches, and PR'ed to `staging`.

The backend and frontend are one [pnpm](https://pnpm.io) workspace with a single
`pnpm-lock.yaml` at the repository root. If a change adds or updates packages, also update
the pnpm dependency hash, as described below.

To run the full-stack smoke tests locally with Nix (builds the package, boots ephemeral
PostgreSQL, runs migrations, and exercises the API, static serving, and headless browser UI):

```bash
nix flake check
```

### Updating the pnpm dependency hash
The Nix build fetches the dependencies in `pnpm-lock.yaml` with `fetchPnpmDeps`, which
needs their hash: `pnpmDeps.hash` in `package.nix`. When a change to `pnpm-lock.yaml` adds
or updates packages, as Renovate's dependency PRs do, the hash changes, and
`nix flake check` and the "Build image check" fail with a hash mismatch until it is
updated. Nix's error reports the right value:

```
error: hash mismatch in fixed-output derivation '/nix/store/…-isopistekortti-pnpm-deps.drv':
         specified: sha256-…
            got:    sha256-…
```

Copy the `got:` value into `pnpmDeps.hash` and commit it to the same branch, for example
on a Renovate PR. The CI log of the failed check has the same error, so this also works
without Nix. To get it locally, run:

```bash
nix build .#isopistekortti.pnpmDeps
```

If that succeeds although `pnpm-lock.yaml` changed, your Nix store may already have the
dependencies under the old hash, which hides a mismatch. Add `--rebuild` to fetch them
again and compare.

To keep these bumps to one a week, Renovate groups non-major npm updates into a single PR.
A newer pnpm from nixpkgs (the weekly `flake.lock` maintenance) can also change the hash.

The pnpm version is pinned in `package.json` (`packageManager` and `devEngines`) to the
`pnpm_12` that nixpkgs ships, and Node to the major of nixpkgs' `nodejs`. Renovate does not
bump either; update them by hand together with `flake.lock`.


## How to get the backend running for development
Pre-requisites: [Node.js](https://nodejs.org/en/download) 24, [pnpm](https://pnpm.io/installation) (for example with `corepack enable pnpm`)
and [Docker](https://docs.docker.com/get-started/get-docker/). `nix develop` provides Node.js and pnpm.

```bash
# setup .env file
cp .env.example .env

# Create separate secrets for the secrets in .env, with for example
openssl rand -hex 32

# navigate to backend directory
cd backend

# install dependencies (for the whole workspace)
pnpm install

# start db
pnpm run db:start

# run dev server, database migrations will run automatically
pnpm run dev

# seed database
pnpm run db:seed

# if you wish to reset the database
pnpm run db:reset
```
The backend should now be running on http://localhost:3000.

Seeding the database creates the following dummy users that can be logged into with the given username and password
```
alice:      'alicepass'     (admin)
bob:        'bobpass'       (non-admin)
charlie:    'charliepass'   (non-admin)
```

To open a psql session into the database, run the following command in `/backend`.
The argument after `-U` should match `DB_USER` in `.env`, and the argument after `-d`
should match `DB_DATABASE` in `.env`.
```bash
# make sure database is running, if not, run
pnpm run db:start

# start a psql session in db
docker compose exec postgres psql -h localhost -U myusername -d isopistekortti
```

## How to get the frontend running for development
Pre-requisites: Node.js and pnpm, as for the [backend](#how-to-get-the-backend-running-for-development).  
Setup .env file as shown in the [backend section](#how-to-get-the-backend-running-for-development), then:
```bash
# navigate to frontend directory
cd frontend

# install dependencies (for the whole workspace)
pnpm install

# run frontend server
pnpm run dev
```

The site should now be running locally on http://localhost:5173


## For Nix users

### Devshell
This project contains a simple `flake.nix` file which exposes a simple devShell output,
which can be entered with `nix develop`, or by using `(nix-)direnv` and a `.envrc` file
at the project root:
```bash
dotenv # if you want to also load variables from .env into the environment
use flake
```

### Building the project with Nix
The `flake.nix` also exposes two packages, `isopistekortti`, and `docker`.
`isopistekortti` is just the project itself (frontend + backend) as one derivation,
which has an executable `isopistekortti` in `$out/bin`. This package can be built with
`nix build .#isopistekortti`.

`docker` is a layered Docker image that runs the aforementioned `isopistekortti`
executable. This package is also the image that gets built and published by the CI/CD
pipeline, and is used in production. This package can be built with `nix build .#docker`

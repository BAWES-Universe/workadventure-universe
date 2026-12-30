# How a change reaches universe.bawes.net

## Branches

- Open pull requests against `universe-develop`. It is what the dev server ([dev.bawes.net](https://dev.bawes.net)) runs.
- `universe` is what runs live. A release is a pull request that brings `universe-develop` into `universe`.

## Checks on a pull request

`.github/workflows/continuous_integration.yml` builds, type checks, lints and tests the services. Adding the `on-dev` label to a pull request puts its branch on the dev server (`dev-server.yml`).

## After a release is merged

`.github/workflows/build-universe-images.yml` runs on the push to `universe`:

1. It works out the version from the `VERSION` file and the latest `v*` tag.
2. It builds the images and pushes them to GitHub Container Registry.
3. It creates the version tag and the GitHub release.
4. It asks Coolify to deploy each service, one at a time, and waits for each one to finish.

`test-universe-images.yml` then starts the built images and runs the browser tests against them.

A push to `universe-develop` builds images tagged `universe-develop` for the dev server. It makes no release and does not touch production.

## Rolling back

Images are also tagged with their commit (`universe-<sha>`). To roll back, point the service at the last good tag in Coolify and redeploy. Database changes are not undone by this.

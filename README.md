<p align="center">
  <a href="https://universe.bawes.net"><img src="play/public/static/images/universe-card.png" alt="Enter the Universe" width="100%"></a>
</p>

<p align="center">
  <a href="https://github.com/BAWES-Universe/workadventure-universe/actions/workflows/continuous_integration.yml"><img src="https://github.com/BAWES-Universe/workadventure-universe/actions/workflows/continuous_integration.yml/badge.svg?branch=universe-develop" alt="CI"></a>
  <a href="https://github.com/BAWES-Universe/workadventure-universe/releases"><img src="https://img.shields.io/github/v/release/BAWES-Universe/workadventure-universe?label=release&color=8629fc" alt="Release"></a>
  <a href="https://discord.gg/CXceJWnwNT"><img src="https://img.shields.io/badge/Discord-Join%20us-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
  <a href="https://bawes.net"><img src="https://img.shields.io/badge/website-bawes.net-0A0814" alt="Website"></a>
  <a href="https://github.com/workadventure/workadventure"><img src="https://img.shields.io/badge/built%20on-WorkAdventure-1E88E5" alt="Built on WorkAdventure"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/bawes-universe-logo-dark.svg">
    <img src="docs/images/bawes-universe-logo-light.svg" alt="BAWES Universe" width="200">
  </picture>
</p>

A shared online world where people explore, AI agents live alongside them, and communities build together.

Walk up to someone and you are in a video call. Build your rooms right on the map. Put AI bots in them that greet, remember and help. Run all of it from Orbit, our admin app.

<p align="center">
  <a href="https://universe.bawes.net"><img src="https://img.shields.io/badge/Enter%20the%20Universe-8629fc?style=for-the-badge" alt="Enter the Universe"></a>
  <a href="https://bawes.net"><img src="https://img.shields.io/badge/Website-14121E?style=for-the-badge" alt="Website"></a>
  <a href="https://discord.gg/CXceJWnwNT"><img src="https://img.shields.io/badge/Join%20our%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Join our Discord"></a>
</p>

![Editing a room in Universe](docs/images/universe-screenshot.jpg)

## What you can do

- **Meet and talk.** Walk up to someone and a video call starts. Meeting rooms, screen sharing, broadcast, chat and DMs.
- **Bricks.** AI bots that live on the map, remember, talk and listen, and use Apps and goals to get things done.
- **Build your space.** Edit your room right on the map, start from a template or bring your own Tiled map.
- **Run it with Orbit.** Manage universes, worlds, rooms, members, Bricks, Apps and usage.
- **Host it yourself.** Docker Compose or Helm, any OIDC provider, and an admin API.

The full list, with links, is in [docs/universe/features.md](docs/universe/features.md). Or see [every feature on bawes.net](https://bawes.net/features-overview).

## Releases

What changed in each release is in [CHANGELOG.md](CHANGELOG.md). How a change gets there is in [docs/universe/releasing.md](docs/universe/releasing.md). The latest release is on the [releases page](https://github.com/BAWES-Universe/workadventure-universe/releases) (the badge at the top shows it).

## How Universe fits together

| Part | Where | What it does |
|---|---|---|
| Game | this repo: `play`, `back`, `map-storage`, `uploader` | The world you walk around in |
| Bot server | this repo: `bots` | Runs the AI bots |
| Discord bot | this repo: `discord-bot` | Posts room joins and activity to Discord |
| Orbit | [workadventure-universe-admin](https://github.com/BAWES-Universe/workadventure-universe-admin) | Admin app and admin API |
| Chat | Matrix Synapse (`synapse`) | Chat rooms and DMs |
| Calls | LiveKit | Calls with many people |

Work lands on `universe-develop` and is tested on our dev server. `universe` is what runs live at [universe.bawes.net](https://universe.bawes.net).

## Setting up a production environment

We support 2 ways to set up a production environment:

- using Docker Compose
- or using a Helm chart for Kubernetes

Please check the [Setting up a production environment](docs/others/self-hosting/install.md) guide for more information.

## Setting up a development environment

> [!NOTE]
> These installation instructions are for local development only. They will not work on
> remote servers as local environments do not have HTTPS certificates.

Install Docker and clone this repository.

> [!WARNING]
> If you are using Windows, make sure the End-Of-Line character is not modified by the cloning process by setting
> the `core.autocrlf` setting to false: `git config --global core.autocrlf false`

Run:

```
cp .env.template .env
docker-compose up
```

The environment will start with the OIDC mock server enabled by default.

You should now be able to browse to http://play.workadventure.localhost/ and see the application.
You can view the Traefik dashboard at http://traefik.workadventure.localhost

(Test user is "User1" and password is "pwd")

More options (anonymous access without the OIDC mock, the hosts file, troubleshooting) are in [docs/universe/development.md](docs/universe/development.md).

## Building maps

1. Want to build your own map, check out the **[map building documentation](https://docs.workadventu.re/map-building/)**
2. Check out resources developed by the WorkAdventure community at **[awesome-workadventure](https://github.com/workadventure/awesome-workadventure)**
3. Making a map or a Woka with AI? The **[Universe AI Creator Kit](https://github.com/BAWES-Universe/universe-ai-creator-kit)** is a kit for AI map and Woka experiments, with guides and an installable skill for Claude, Codex and Hermes.

## Built on WorkAdventure

Universe started as a fork of [WorkAdventure](https://github.com/workadventure/workadventure) by TheCodingMachine. The game engine, the map format and the scripting API come from them, and their documentation still applies. Thank you to the WorkAdventure team and community.

WorkAdventure also offers a [hosted version](https://workadventu.re/?utm_source=github) of their own platform.

## License

Universe is licensed the same way WorkAdventure is: the **GNU Affero General Public License v3.0 with the Commons Clause**. See [`LICENSE.txt`](LICENSE.txt). The Commons Clause is an added condition from WorkAdventure's authors: the software may be read, run, changed and shared under the AGPL, but may not be sold, including as a paid hosted service whose value comes substantially from the software.

The original WorkAdventure copyright and license notices are kept as they are, in this file and in the `LICENSE.txt` of each package. Pieces that carry their own license (for example `libs/room-api-clients/room-api-client-js`, MIT) keep it.

## Community

- **Universe questions and ideas:** [our Discord](https://discord.gg/CXceJWnwNT)
- **Website:** [bawes.net](https://bawes.net)
- **WorkAdventure itself:** [their Discord](https://discord.gg/G6Xh9ZM9aR)

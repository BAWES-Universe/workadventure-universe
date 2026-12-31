# Map-storage

The map-storage component is in charge of:

- serving map files and assets to the game over HTTP
- accepting uploads of new maps and assets (as a ZIP file)
- editing the uploaded maps. The map-storage will receive edit messages from the back container directly.

> **Note**
> Maps do not have to be stored in the map-storage. They can be stored on any web server on the web and WorkAdventure
> can fetch them from this webserver. However, if you want to edit a map, you need to store the map in the map-storage.
> It is the only place where WorkAdventure has right accesses to edit a map.

```mermaid
graph LR
    A[Browser] --> B(Traefik)
    subgraph docker-compose
    B --> C(Map-storage)
    B --> D(Pusher)
    D --> F(Back)
    F -->|gRPC| C
    end
```

## Uploading a demo map

By default, the map-storage container contains nothing.
You can upload a demo map using a simple command:

```bash
$ cd map-storage
$ npm run upload-test-map
```

> **Note:**
> This command only works for the dev environment and must be run out of the container.

This test map is accessible at http://play.workadventure.localhost/~/maps/areas.json

## Configuration

The map-storage currently supports 2 backends:

- "disk" backend to store maps on the hard-drive of the map-storage
- "S3" to store the maps in any Amazon S3-compatible storage

Configuration is done using environment variables.

If S3 related environment variables are found, map-storage will default to S3.
Otherwise, the `STORAGE_DIRECTORY` environment variable is used to find the root directory of the maps.

Note: in the Docker image, the `STORAGE_DIRECTORY` defaults to `/maps` at the root of the container. 

Take a look at `src/Enum/EnvironmentVariables.ts` for a complete list of supported configuration parameters.

### Replacing maps at the root of an S3 bucket

With `USE_DOMAIN_NAME_IN_PATH=false`, a ZIP uploaded at the root replaces the files of the whole bucket. It removes
only files that carry map-storage's mark (`written-by: map-storage` in their object metadata), so other services'
files in the same bucket are left alone, as is any file that cannot be read. A second map-storage writes the same mark:
do not share the bucket with one, or a root upload removes its files too. Files written before this mark existed have
none and stay until removed by hand.

### Configuring authentication

The `/upload` endpoint MUST be protected by authentication.

As of now, the map-storage supports 3 mechanisms for authentication basic enough (there is no integration with third party systems yet).

- Basic auth (with environment variable `ENABLE_BASIC_AUTHENTICATION=true`)
- Digest auth (with environment variable `ENABLE_DIGEST_AUTHENTICATION=true`)
- Bearer token (with environment variable `ENABLE_BEARER_AUTHENTICATION=true`)

If "Basic" or "Digest", you must use the `AUTHENTICATION_USER` and `AUTHENTICATION_PASSWORD` environment variable to pass the (only) valid user.

If "Bearer", you must use the `AUTHENTICATION_TOKEN` environment variable to set the (only, hard-coded) credential
or you can use the `AUTHENTICATION_VALIDATOR_URL` environment variable to set a remote URL used to validate the credential.

> **Note**
> Contributions are welcome to improve this. Behind the scene, we use "passport" to the authentication.

## API

### File upload

## Endpoints that require Authentication

Closed endpoints require // TODO

### Upload a map / a world

Upload files to the map-storage. Uploading is done in ZIP files.

**URL** : `/upload`

**Method** : `POST`

**Auth required** : YES

Parameters in POST must be passed with the `multipart/form-data` encoding.

Parameters:

* **file** (compulsory): the uploaded ZIP file. Must not be encrypted.
* **directory** (optional): the sub-directory we are performing the upload in.

If `directory` is not passed, upload is performed at the root of the storage directory ("/").

> **Warning**
> The `upload` endpoint will delete ALL files within `directory` before uploading new files.

**Response**:

- 200: OK. The body is `File successfully uploaded.` If the ZIP holds a [recovery copy](#recovery-copies) that differs
  from the one already stored, the stored one is kept and the body goes on to name the entries left unchanged.
- 400: Validation error (for instance: invalid maps)
  **Sample:**
  ```json
  {
    'missing-image/MissingImage.tmj': [
      {
        type: 'error',
        message: 'Image of the tileset "XXX": "xxx.png" is not loadable.',
        details: '',
        link: ''
      }
    ]
  }
  ```

## S3 permissions

The credentials must be able to write, read and delete any object in the map folders, and to list the bucket
(`s3:ListBucket`). Whether the bucket can refuse a second create and a stale write is checked once, with a scratch
object, and taken to hold for every key. Without `s3:ListBucket` a missing file answers 403, which cannot be told from a
refused one: map-storage then reports the refusal, and the game server keeps the areas of such a room closed.

The store must honour `If-Match` and `If-None-Match`. One that only refuses a second create still takes new rooms, but
refuses every change to a room that exists: without `If-Match` an older copy could silently be written over a newer one.
Ceph stores (Hetzner Object Storage among them) take the `If-Match` ETag only without its quotes; the check finds
this and sends it that way.

## Recovery copies

When map-storage cannot save an edit over a room's file without losing something, it keeps a copy beside the file, named
`<room>.wam.unsaved-<hash>.bak` or `<room>.wam.replaced-<hash>.bak`. To read one, copy it to a new name with `POST /copy`.

The copies sit in the same store as the maps, so keep that store private: the public reads maps through map-storage,
never from the store itself (the local MinIO overlay is for development only). A bucket made public by an earlier
setup stays public: close it with `mc anonymous set none <alias>/<bucket>`. Before rolling back to a map-storage
version without recovery copies, move or delete the `.bak` copies.

A single recovery copy cannot be deleted or moved through the API. To remove one, delete that file directly in the
storage (under `STORAGE_DIRECTORY` on disk, or the object in the S3 bucket). Deleting the whole folder through the API
also removes the copies in it, along with everything else there.

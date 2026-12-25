import { v4 } from "uuid";
//import {HttpRequest, HttpResponse} from "uWebSockets.js";
//import {Readable} from 'stream'
import { AxiosError } from "axios";
import { Express, NextFunction, Request, Response } from "express";
import multer from "multer";
import * as Sentry from "@sentry/node";
import { chatFileLimits, serviceFileLimits, type UploadLimits } from "../Service/ChatFileLimits";
import { uploaderService, CdnNotConfiguredError } from "../Service/UploaderService";
import { getCdnProvider, isCdnConfigured } from "../Service/StorageProviderService";
import { ByteLenghtBufferException } from "../Exception/ByteLenghtBufferException";
import {
  ENABLE_CHAT_UPLOAD,
  S3_CDN_USER_REFS_PUBLIC_URL,
  S3_CDN_BOT_GENS_PUBLIC_URL,
  S3_CDN_USER_REFS_BUCKET,
  S3_CDN_BOT_GENS_BUCKET,
  BOT_SERVICE_TOKEN,
  SECRET_KEY,
  UPLOAD_MAX_FILESIZE,
  UPLOADER_URL,
} from "../Enum/EnvironmentVariable";
import {
  AUDIO_MESSAGE_ID_REGEX,
  getAudioContentType,
  getAudioExtension,
  validateAudioMessage,
} from "../Service/AudioMessageValidator";
import {
  isValidPlayAuthToken,
  playGameIdentifier,
} from "../Service/PlayAuthToken";
import {
  RECEIPT_PURPOSES,
  RECEIPT_REFRESH_MS,
  RECEIPT_TTL_MS,
  ReceiptTooLongError,
  readReceipt,
  sha256Hex,
  signReceipt,
  type ReceiptPurpose,
} from "../Service/UploadReceipt";
import { HttpResponseDevice } from "./HttpResponseDevice";

// What the uploader names a stored file: a UUID, with the file's extension (up to 16 characters, as MimeType.ts keeps) kept.
const CHAT_FILE_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{1,16})?$/i;

/** What a form adds around its files (names, boundaries). */
const FORM_ROOM = 1024 * 1024;

/** True when the request carries the bot server's service token (our own services). */
function isFromBotService(request: Request): boolean {
  const botServiceToken = request.headers["x-bot-service-token"];
  return !!BOT_SERVICE_TOKEN && botServiceToken === BOT_SERVICE_TOKEN;
}

/** Where a stored chat file can be read: the bucket's public link, a signed one, or the uploader's own path. */
async function locationOf(bucket: string | undefined, fileUuid: string): Promise<string> {
  if (bucket === S3_CDN_USER_REFS_BUCKET && S3_CDN_USER_REFS_PUBLIC_URL) return `${S3_CDN_USER_REFS_PUBLIC_URL}/${fileUuid}`;
  if (bucket === S3_CDN_BOT_GENS_BUCKET && S3_CDN_BOT_GENS_PUBLIC_URL) return `${S3_CDN_BOT_GENS_PUBLIC_URL}/${fileUuid}`;
  if (bucket) {
    const cdnProvider = getCdnProvider(bucket);
    if (cdnProvider) return cdnProvider.getSignedUrl(fileUuid);
  }
  return `${UPLOADER_URL}/upload-file/${fileUuid}`;
}

/**
 * Where the files this uploader hands out are read, besides its own path: the buckets' public links, or the start of their signed ones.
 * The game runs a nearby chat web page by itself only from one of these.
 */
export async function fileAddresses(): Promise<string[]> {
  const buckets: [string | undefined, string | undefined][] = [
    [S3_CDN_USER_REFS_BUCKET, S3_CDN_USER_REFS_PUBLIC_URL],
    [S3_CDN_BOT_GENS_BUCKET, S3_CDN_BOT_GENS_PUBLIC_URL],
  ];
  const addresses: string[] = [];
  for (const [bucket, publicUrl] of buckets) {
    if (publicUrl) {
      addresses.push(`${publicUrl.replace(/\/+$/, "")}/`);
      continue;
    }
    const provider = bucket ? getCdnProvider(bucket) : null;
    if (!provider) continue;
    try {
      const signed = new URL(await provider.getSignedUrl("any"));
      addresses.push(`${signed.origin}${signed.pathname.replace(/any$/, "")}`);
    } catch (error) {
      console.warn("Could not tell where a bucket's files are read", error);
    }
  }
  return addresses;
}

/**
 * For a file kept in a bucket whose link is signed (it runs out), the uploader's own lasting link to it, written with the address this
 * uploader is reached at from outside: a bot server may know the uploader only by a name inside its network, which a browser cannot open.
 */
export function lastingLocationOf(bucket: string | undefined, fileUuid: string, location: string): { lastingLocation?: string } {
  if (!bucket || !UPLOADER_URL || location.startsWith(`${UPLOADER_URL}/upload-file/`)) return {};
  const isChatBucket = bucket === S3_CDN_USER_REFS_BUCKET || bucket === S3_CDN_BOT_GENS_BUCKET;
  const publicUrl = bucket === S3_CDN_USER_REFS_BUCKET ? S3_CDN_USER_REFS_PUBLIC_URL : S3_CDN_BOT_GENS_PUBLIC_URL;
  // A bucket with a public link already answered with it, which lasts
  if (!isChatBucket || publicUrl) return {};
  return { lastingLocation: `${UPLOADER_URL.replace(/\/+$/, "")}/chat-file/${encodeURIComponent(bucket)}/${encodeURIComponent(fileUuid)}` };
}

/** What a player says an upload is for; anything else is a chat file. */
function purposeOf(value: unknown): ReceiptPurpose {
  return RECEIPT_PURPOSES.includes(value as ReceiptPurpose) ? (value as ReceiptPurpose) : "chat-file";
}

class DisabledChat extends Error {}

export class FileController {
  constructor(private App: Express) {
    this.App = App;

    if (!SECRET_KEY) {
      console.warn(
        "SECRET_KEY is not set: uploads from players are refused. Set it to the same value as play's SECRET_KEY."
      );
    }
    this.uploadAudioMessage();
    this.downloadAudioMessage();
    this.downloadFile();
    this.chatFile();
    this.uploadFile();
    this.refreshReceipt();
    this.deleteUploadedFile();
    this.ping();
    this.config();
  }

  uploadAudioMessage() {
    this.App.post("/upload-audio-message", (request, response) => {
      // The handler is async; nothing that goes wrong in it may be left unhandled
      this.receiveAudioMessage(request, response).catch((e) => {
        console.error(e);
        Sentry.captureException(e);
        if (!response.headersSent) {
          response.status(500).send("Internal server error");
        }
      });
    });
  }

  private async receiveAudioMessage(request: Request, response: Response): Promise<void> {
    // Checked before multer so that unauthenticated bodies are never buffered. Without a key there is nothing to
    // check a session against, so nobody gets in.
    if (!SECRET_KEY) {
      response.status(503).json({ message: "uploads-not-configured" });
      return;
    }
    if (!isValidPlayAuthToken(request.header("authorization"), SECRET_KEY)) {
      response.status(401).json({ message: "not-logged" });
      return;
    }

    const { audio } = await chatFileLimits();
    const uploadAudio = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: audio + 1, files: 1 },
    }).single("file");
    uploadAudio(request, response, (err: unknown) => {
      (async () => {
        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_SIZE") {
            return response.status(413).json({
              message: "file-too-big",
              maxFileSize: audio,
            });
          }
          return response.status(400).send("Invalid upload.");
        }
        if (err) {
          throw err;
        }
        if (!request.file) {
          return response.status(400).send("No files were uploaded.");
        }

        const extension = validateAudioMessage(
          request.file.originalname,
          request.file.mimetype,
          request.file.buffer
        );
        if (extension === undefined) {
          return response
            .status(415)
            .json({ message: "unsupported-audio-file" });
        }

        // The extension is part of the id so that the download serves an audio Content-Type.
        const audioMessageId = `${v4()}.${extension}`;

        await uploaderService.uploadTempFile(
          audioMessageId,
          request.file.buffer,
          60
        );

        return response.status(200).json({
          id: audioMessageId,
          path: `/download-audio-message/${audioMessageId}`,
        });
      })().catch((e) => {
        console.error(e);
        Sentry.captureException(e);
        if (!response.headersSent) {
          response.status(500).send("Internal server error");
        }
      });
    });
  }

  downloadAudioMessage() {
    this.App.get("/download-audio-message/:id", (request, response) => {
      (async () => {
        const id = request.params["id"];
        const extension = getAudioExtension(id);
        if (!AUDIO_MESSAGE_ID_REGEX.test(id) || extension === undefined) {
          return response.status(404).send("Cannot find file");
        }

        const buffer = await uploaderService.getTemp(id);
        if (buffer == undefined) {
          return response.status(404).send("Cannot find file");
        }

        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader(
          "Content-Disposition",
          `inline; filename="audio.${extension}"`
        );
        response.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; sandbox"
        );
        response.type(getAudioContentType(extension));
        return response.status(200).send(buffer);
      })().catch((e) => {
        console.error(e);
        Sentry.captureException(e);
        if (!response.headersSent) {
          response.status(500).send("Internal server error");
        }
      });
    });
  }

  downloadFile() {
    this.App.get("/upload-file/:id", (request, response) => {
      const id = request.params["id"];
      const targetDevice = new HttpResponseDevice(id, response);
      uploaderService.copyFile(id, targetDevice).catch((e) => {
          console.error(e);
          return response.status(500).send("Internal server error");
      });
    });
  }

  /**
   * A lasting link to a chat file kept in one of the CDN buckets: it sends the browser on to the file's public link,
   * or to a fresh signed one when the bucket has no public link (a signed link expires, so a saved one can't be kept).
   * Only the two chat buckets, and only uploader file ids (a UUID with its extension), are ever looked up.
   */
  chatFile() {
    this.App.get("/chat-file/:bucket/:id", (request, response) => {
      const bucket = request.params["bucket"];
      const id = request.params["id"];
      const publicUrl =
        bucket === S3_CDN_USER_REFS_BUCKET
          ? S3_CDN_USER_REFS_PUBLIC_URL
          : bucket === S3_CDN_BOT_GENS_BUCKET
          ? S3_CDN_BOT_GENS_PUBLIC_URL
          : undefined;
      const isChatBucket =
        !!bucket && (bucket === S3_CDN_USER_REFS_BUCKET || bucket === S3_CDN_BOT_GENS_BUCKET);
      if (!isChatBucket || !CHAT_FILE_ID_REGEX.test(id)) {
        response.status(404).json({ message: "not-found" });
        return;
      }
      response.setHeader("Cache-Control", "no-store");
      if (publicUrl) {
        response.redirect(302, `${publicUrl}/${id}`);
        return;
      }
      const provider = getCdnProvider(bucket);
      if (!provider) {
        response.status(404).json({ message: "not-found" });
        return;
      }
      provider
        .getSignedUrl(id)
        .then((link) => response.redirect(302, link))
        .catch((e) => {
          console.error(e);
          Sentry.captureException(e);
          if (!response.headersSent) response.status(500).send("Internal server error");
        });
    });
  }

  uploadFile() {
    // Bytes of players' and services' uploads held in memory until they are stored.
    let held = 0;

    // Checked before multer so that a body from somebody who never opened the game is never buffered.
    const requireGameSession = (
      request: Request,
      response: Response,
      next: NextFunction
    ) => {
      if (isFromBotService(request)) {
        next();
        return;
      }
      // Without a key there is nothing to check a session against, so nobody gets in (it used to let everyone in).
      if (!SECRET_KEY) {
        response.status(503).json({ message: "uploads-not-configured" });
        return;
      }
      // Who the session is, read once: the receipt of this upload names this one, whatever the session does while the file is stored
      const who = playGameIdentifier(request.header("authorization"), SECRET_KEY);
      if (who) {
        response.locals.gameIdentifier = who;
        next();
        return;
      }
      response.status(401).json({ message: "not-logged" });
    };

    const readFiles = async (
      request: Request,
      response: Response,
      next: NextFunction
    ) => {
      const service = isFromBotService(request);
      const owner = await chatFileLimits();
      const limits = service ? serviceFileLimits(owner) : owner;
      response.locals.uploadLimits = limits;
      // The multipart purpose may come after its file. Check the whole batch against its
      // destination before writing any object. Busboy signals LIMIT_FILE_SIZE at equality.
      // Recorded notes and other audio are never held below what was accepted before the owner's limits.
      const upper = Math.max(limits.person, limits.brick, service ? 0 : Number(UPLOAD_MAX_FILESIZE));
      const upload = multer({
        storage: multer.memoryStorage(),
        // Busboy signals at equality, so one more byte lets a file of exactly the limit through.
        limits: { files: limits.files, fileSize: upper + 1 },
      }).any();
      upload(request, response, (err: unknown) => {
        // Already answered, for holding too much (below).
        if (response.headersSent) return;
        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_SIZE") {
            response
              .status(413)
              .json({ message: "file-too-big", maxFileSize: service && upper === Number(UPLOAD_MAX_FILESIZE) ? UPLOAD_MAX_FILESIZE : upper });
            return;
          }
          if (err.code === "LIMIT_FILE_COUNT") {
            response.status(400).json({ message: "too-many-files" });
            return;
          }
          response.status(400).send("Invalid upload.");
          return;
        }
        if (err) {
          next(err);
          return;
        }
        next();
      });
      // One request may hold what ten files could before the owner's limits, and players' requests together twice that.
      const requestMax = Math.max(limits.files * Number(UPLOAD_MAX_FILESIZE), upper);
      let own = 0;
      const release = () => {
        held -= own;
        own = 0;
      };
      response.once("close", release);
      request.on("data", (chunk: Buffer) => {
        if (response.headersSent) return;
        own += chunk.length;
        held += chunk.length;
        const tooBig = own > requestMax + FORM_ROOM;
        if (!tooBig && (service || held <= 2 * (requestMax + FORM_ROOM))) return;
        request.unpipe();
        release();
        if (tooBig) response.status(413).json({ message: "file-too-big", maxFileSize: upper });
        else response.status(503).json({ message: "busy" });
        request.resume();
      });
    };

    this.App.post("/upload-file", requireGameSession, readFiles, async (request, response) => {
      if (!request.files) {
        return response.status(400).send("No files were uploaded.");
      }

      const botServiceToken = request.headers["x-bot-service-token"] as string | undefined;
      
      // Bot service token check: if valid, route to bot-gens bucket and skip user auth
      const isBotUpload = BOT_SERVICE_TOKEN && botServiceToken === BOT_SERVICE_TOKEN;
      const bucket: string | undefined = isBotUpload
        ? (S3_CDN_BOT_GENS_BUCKET || undefined)
        : (S3_CDN_USER_REFS_BUCKET || S3_CDN_BOT_GENS_BUCKET || undefined);

      const limits: UploadLimits = response.locals.uploadLimits;
      const maxFileSize = purposeOf(request.body.purpose) === "guest-brick" ? limits.brick : limits.person;
      if (!request.files || (request.files as Express.Multer.File[]).length > limits.files) {
        return response.status(400).json({ message: "too-many-files" });
      }
      const files = request.files as Express.Multer.File[];

      try {
        const uploadedFiles: {
          name: string;
          id: string;
          location: string;
          size: number;
          lastModified: Date;
          type?: string;
          receipt?: string;
          lastingLocation?: string;
        }[] = [];

        const capFor = (file: Express.Multer.File) =>
          file.mimetype.startsWith("audio/") ? Math.max(maxFileSize, Number(UPLOAD_MAX_FILESIZE)) : maxFileSize;
        if (files.some((file) => file.buffer.byteLength > capFor(file))) {
          throw new ByteLenghtBufferException("file-too-big");
        }
        for (const file of files) {
          // This is needed because of a bug in busboy. Remove this when https://github.com/expressjs/multer/pull/1158 is merged
          const filename = Buffer.from(file.originalname, "latin1").toString(
            "utf8"
          );
          // Server-side unsafe extension check (matches frontend)
          const ext = filename
            .substring(filename.lastIndexOf("."))
            .toLowerCase();
          const UNSAFE_EXTENSIONS = [
            ".exe", ".bat", ".cmd", ".com", ".msi", ".scr",
            ".jar", ".dmg", ".pkg", ".app", ".sh", ".bash",
            ".vbs", ".ps1", ".pl", ".py", ".rb",
          ];
          if (UNSAFE_EXTENSIONS.includes(ext)) {
            throw new Error(`Unsafe file type: ${ext}`);
          }
          // Always check file size locally, regardless of ADMIN_API_URL
          if (!ENABLE_CHAT_UPLOAD) {
            throw new DisabledChat("Upload is disabled");
          }
          const fileUuid = await uploaderService.uploadFile(
            filename,
            file.buffer,
            file.mimetype,
            bucket
          );
          const location = await locationOf(bucket, fileUuid);
          // A player's upload comes with a receipt: who uploaded which bytes, so a bot server can trust the file a guest names
          const now = Date.now();
          const uploader: string | null = !isBotUpload && SECRET_KEY && typeof response.locals.gameIdentifier === "string" ? response.locals.gameIdentifier : null;
          let receipt: string | undefined;
          if (uploader && SECRET_KEY) {
            try {
              receipt = signReceipt(
                {
                  sub: uploader,
                  aud: purposeOf(request.body?.purpose),
                  fid: fileUuid,
                  bkt: bucket ?? null,
                  loc: location,
                  sha256: sha256Hex(file.buffer),
                  name: filename.slice(0, 255),
                  type: file.mimetype || "application/octet-stream",
                  size: file.buffer.byteLength,
                  len: "unmeasured",
                  iat: now,
                  exp: now + RECEIPT_TTL_MS,
                },
                SECRET_KEY
              );
            } catch (error) {
              // A file nobody can name again is not kept: the one stored for this call is taken back before the call is refused
              await uploaderService.deleteFileById(fileUuid).catch((deleteError: unknown) => console.error(deleteError));
              throw error;
            }
          }
          uploadedFiles.push({
            name: filename,
            id: fileUuid,
            location: location,
            size: file.buffer.byteLength,
            lastModified: new Date(),
            type: file.mimetype,
            ...(receipt ? { receipt } : {}),
            ...lastingLocationOf(bucket, fileUuid, location),
          });
        }

        if (uploadedFiles.length === 0) {
          throw new Error("Error upload file");
        }

        response.status(200);
        return response.json(uploadedFiles);
      } catch (err) {
        if (err instanceof ByteLenghtBufferException) {
          response.status(413);
          return response.json({
            message: err.message,
            maxFileSize:
              isBotUpload && maxFileSize === Number(UPLOAD_MAX_FILESIZE) ? UPLOAD_MAX_FILESIZE : maxFileSize,
          });
        } else if (err instanceof AxiosError) {
          const status = err.response?.status;
          if (status) {
            if (status == 413) {
              response.status(413);
            } else if (status == 423) {
              response.status(423);
            } else {
              response.status(401);
            }
            return response.json({
              message: err.response?.data?.message,
              maxFileSize: err.response?.data.maxFileSize,
            });
          }
          console.error(err);
          response.status(500);
          return response.json({ message: "Internal server error" });
        } else if (err instanceof ReceiptTooLongError) {
          response.status(400);
          return response.json({ message: err.message });
        } else if (err instanceof DisabledChat) {
          response.status(401);
          return response.json({ message: "disabled" });
        } else if (err instanceof CdnNotConfiguredError) {
          response.status(400);
          return response.json({
            message: err.message,
          });
        } else {
          console.error(err);
          response.status(500);
          return response.json({ message: "Internal server error" });
        }
      }
    });
  }

  /**
   * Renews the receipt of a file its uploader still holds (after a reconnect, so nothing is uploaded twice): the same game
   * session as the upload's, and a receipt this uploader signed that ran out at most a week ago. The hash stays the upload's,
   * so a file replaced since is still refused where it is read.
   */
  refreshReceipt() {
    this.App.post("/receipt/refresh", (request, response) => {
      if (!SECRET_KEY) {
        response.status(503).json({ message: "uploads-not-configured" });
        return;
      }
      const uploader = playGameIdentifier(request.header("authorization"), SECRET_KEY);
      if (!uploader) {
        response.status(401).json({ message: "not-logged" });
        return;
      }
      const now = Date.now();
      const claims = readReceipt(request.body?.receipt, SECRET_KEY, now, RECEIPT_REFRESH_MS);
      if (!claims || claims.sub !== uploader) {
        response.status(403).json({ message: "not-yours" });
        return;
      }
      (async () => {
        const location = await locationOf(claims.bkt ?? undefined, claims.fid);
        const { iss: _iss, v: _v, kid: _kid, ...rest } = claims;
        const receipt = signReceipt({ ...rest, loc: location, iat: now, exp: now + RECEIPT_TTL_MS }, SECRET_KEY);
        response.json({ receipt, location });
      })().catch((e) => {
        console.error(e);
        Sentry.captureException(e);
        if (!response.headersSent) response.status(500).json({ message: "Internal server error" });
      });
    });
  }

  deleteUploadedFile() {
    // Nothing in the game deletes uploads: only our own services (the bot server) may, with their service token.
    this.App.delete("/upload-file/:fileId", (request, response) => {
      if (!isFromBotService(request)) {
        response.status(401).json({ message: "not-allowed" });
        return;
      }
      (async () => {
        const fileId = decodeURI(request.params["fileId"]);
        await uploaderService.deleteFileById(fileId);
        return response.json({ message: "ok", id: fileId });
      })().catch((e) => {
        console.error(e);
        if (!response.headersSent) {
          response.status(500).json({ message: "Internal server error" });
        }
      });
    });
  }

  ping() {
    this.App.get("/ping", (req, res) => {
      res.status(200).send("pong");
    });
  }

  config() {
    this.App.get("/config", async (req, res) => {
      res.json({
        cdnConfigured: isCdnConfigured(),
        fileAddresses: await fileAddresses(),
      });
    });
  }
}

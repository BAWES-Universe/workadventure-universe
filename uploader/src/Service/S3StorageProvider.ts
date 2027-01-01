import {Readable} from "stream";
import AWS, {S3} from "aws-sdk";
import {CORSRules} from "aws-sdk/clients/s3";
import {
    AWS_ACCESS_KEY_ID,
    AWS_BUCKET,
    AWS_DEFAULT_REGION,
    AWS_ENDPOINT,
    AWS_SECRET_ACCESS_KEY,
    UPLOADER_AWS_SIGNED_URL_EXPIRATION
} from "../Enum/EnvironmentVariable";
import {StorageProvider} from "./StorageProvider";
import {TargetDevice} from "./TargetDevice";
import {mimeTypeManager} from "./MimeType";

export class S3StorageProvider implements StorageProvider {
    private s3: AWS.S3 | undefined;

    constructor(
        private bucketName: string = AWS_BUCKET ?? '',
        private region: string | undefined = AWS_DEFAULT_REGION,
        private endpoint: string | undefined = AWS_ENDPOINT,
        private accessKeyId: string | undefined = AWS_ACCESS_KEY_ID,
        private secretAccessKey: string | undefined = AWS_SECRET_ACCESS_KEY,
    ) {
    }

    static isEnabled(): boolean {
        return !!AWS_BUCKET && !!AWS_ACCESS_KEY_ID && !!AWS_SECRET_ACCESS_KEY && !!AWS_DEFAULT_REGION
    }

    async upload(fileUuid: string, chunks: Buffer, mimeType:string|undefined, bucket?: string): Promise<string> {
        const targetBucket = bucket || this.bucketName;
        if (!targetBucket) {
            throw new Error("No bucket configured for upload");
        }
        // Public CDN URLs bypass the uploader, so store safe response metadata too. Never trust the multipart type.
        const uploadParams: S3.Types.PutObjectRequest = {
            Bucket: targetBucket,
            Key: fileUuid,
            Body: chunks,
            ContentType: mimeTypeManager.getSafeMimeTypeByFileName(fileUuid),
            ContentDisposition: mimeTypeManager.getContentDispositionByFileName(fileUuid),
        };

        //upload file in data
        await this.S3().upload(uploadParams,  (err, data)  => {
            if (err || !data) {
                throw err;
            }
            return data;
        }).promise();
        return fileUuid
    }

    async getSignedUrl(key: string): Promise<string> {
        // Overrides also protect old objects whose stored metadata predates this policy.
        const params = {
            Bucket: this.bucketName,
            Key: key,
            Expires: UPLOADER_AWS_SIGNED_URL_EXPIRATION,
            ResponseContentType: mimeTypeManager.getSafeMimeTypeByFileName(key),
            ResponseContentDisposition: mimeTypeManager.getContentDispositionByFileName(key),
        };
        return await this.S3().getSignedUrlPromise('getObject', params);
    }

    /** The size of a stored file, or undefined when there is no such file. */
    async sizeOf(key: string): Promise<number | undefined> {
        try {
            const head = await this.S3().headObject({ Bucket: this.bucketName, Key: key }).promise();
            return head.ContentLength;
        } catch (error) {
            if ((error as { statusCode?: number }).statusCode === 404) return undefined;
            throw error;
        }
    }

    /** A stored file's bytes, or one part of them (both ends included). */
    read(key: string, part?: { start: number; end: number }): Readable {
        const range = part ? { Range: `bytes=${part.start}-${part.end}` } : {};
        const request = this.S3().getObject({ Bucket: this.bucketName, Key: key, ...range });
        const stream = request.createReadStream();
        // Closing the stream does not end the request: a cancelled download would hold its connection to storage.
        stream.once("close", () => {
            if (!stream.readableEnded) request.abort();
        });
        return stream;
    }

    async deleteFileById(fileId: string): Promise<void> {
        const deleteParams: S3.Types.DeleteObjectRequest = {
            Bucket: this.bucketName,
            Key: fileId
        };
        await this.S3().deleteObject(deleteParams).promise();
    }

    async copyFile(fileId: string, target: TargetDevice): Promise<void> {
        const link = await this.getSignedUrl(fileId);
        target.copyFromLink(link);
    }

    private S3() {
        if (this.s3 === undefined) {
            // Create S3 service object with per-instance credentials
            const options: AWS.S3.ClientConfiguration = {
                apiVersion: '2006-03-01',
                signatureVersion: 'v4',
                s3ForcePathStyle: true,
                accessKeyId: this.accessKeyId,
                secretAccessKey: this.secretAccessKey,
                region: this.region,
            };
            if (this.endpoint){
                (options as Record<string, unknown>).endpoint = this.endpoint
            }
            if (!this.bucketName) throw new Error(`Bucket name must be set on S3StorageProvider`)
            this.s3 = new AWS.S3(options);
            const corsRules:CORSRules = [
                {
                    "AllowedHeaders": [ "Authorization" ],
                    "AllowedMethods": [ "GET", "HEAD" ],
                    // It must be a wildcard because file will be downloaded via redirect and origin is set to null
                    "AllowedOrigins": [ "*" ],
                    "ExposeHeaders": [ "Access-Control-Allow-Origin" ]
                }
            ]
            this.s3.putBucketCors({Bucket: this.bucketName, CORSConfiguration: {CORSRules: corsRules}}).promise()
                .catch(err => {
                    console.log("Could not setup CORS for S3 bucket", err);
                })
        }
        return this.s3
    }
}
export const s3StorageProvider = S3StorageProvider.isEnabled()? new S3StorageProvider() : null;

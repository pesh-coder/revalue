import type { CollectionBeforeOperationHook, CollectionBeforeChangeHook } from 'payload'
import { fileTypeFromBuffer } from 'file-type'
import { readFile } from 'node:fs/promises'
import { APIError } from 'payload'
import { S3Client, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
// Where the storage plugin puts a browser upload: <prefix>/<per-upload id>/<filename>.
// The per-upload id stops two files with the same name overwriting each other.
export const cloudObjectKey = (
  collectionSlug: string,
  data: { prefix?: string | null; _objectKey?: string | null; filename: string },
) => [data.prefix || collectionSlug, data._objectKey, data.filename].filter(Boolean).join('/')

// Shown to the person uploading; a plain Error would appear only as "Something went wrong".
const uploadError = (message: string) => new APIError(message, 400, null, true)

export const validateUpload: CollectionBeforeOperationHook = async ({ args, operation, req }) => {
  if ((operation !== 'create' && operation !== 'update') || !req.file) return args
  const file = req.file
  if (file.size > 15 * 1024 * 1024) throw uploadError('Files must be 15 MB or smaller.')
  const bytes = file.data?.length
    ? file.data
    : file.tempFilePath
      ? await readFile(file.tempFilePath)
      : undefined
  if (!bytes) throw uploadError('The upload could not be validated.')
  await validateBytes(bytes, file.mimetype)
  return args
}
async function validateBytes(bytes: Uint8Array, mime: string) {
  const detected = await fileTypeFromBuffer(bytes)
  const allowed = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ]
  if (mime === 'text/csv') {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (/\x00|<\s*(?:script|html|svg|iframe)\b/i.test(text) || detected)
      throw uploadError('Upload a plain UTF-8 CSV file.')
  } else if (!detected || !allowed.includes(detected.mime) || detected.mime !== mime) {
    throw uploadError('The actual file type must match a supported image, PDF or Excel workbook.')
  }
}
export const validateCloudUpload: CollectionBeforeChangeHook = async ({
  data,
  originalDoc,
  collection,
  req,
}) => {
  if (req.file?.data?.length) return data
  if (!process.env.S3_BUCKET || !data.filename || data.filename === originalDoc?.filename)
    return data
  if (data.prefix && data.prefix !== collection.slug)
    throw uploadError('Use the collection media folder.')
  if (!/^[^/\\]+$/.test(data.filename)) throw uploadError('Invalid upload filename.')
  const client = new S3Client({
    region: process.env.S3_REGION || 'auto',
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
    },
  })
  const key = cloudObjectKey(collection.slug, { ...data, filename: data.filename })
  try {
    const object = await client.send(
      new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key }),
      { abortSignal: AbortSignal.timeout(15000) },
    )
    if (!object.Body || !object.ContentLength || object.ContentLength > 15 * 1024 * 1024)
      throw uploadError('Files must be 15 MB or smaller.')
    const chunks: Uint8Array[] = []
    let length = 0
    for await (const chunk of object.Body as AsyncIterable<Uint8Array>) {
      length += chunk.length
      if (length > 15 * 1024 * 1024) throw uploadError('Files must be 15 MB or smaller.')
      chunks.push(chunk)
    }
    await validateBytes(Buffer.concat(chunks), data.mimeType || object.ContentType || '')
  } catch (error) {
    req.payload.logger.error({ err: error, key }, `Cloud upload check failed for ${key}`)
    await client
      .send(new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key }))
      .catch(() => {})
    if (error instanceof APIError) throw error
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    throw uploadError(
      `The uploaded file could not be checked in storage (${reason.slice(0, 160)}). Try again, or send this message to the developer.`,
    )
  } finally {
    client.destroy()
  }
  return data
}

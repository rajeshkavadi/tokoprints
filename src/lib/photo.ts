import { PHOTO_LIMIT } from "./print-requests";

const LONGEST_SIDE = 1600;

/**
 * Redraws a picture as a JPEG no larger than needed. Redrawing also drops hidden
 * camera data such as the GPS position, so it never leaves the customer's device.
 */
export async function preparePhoto(source: Blob | HTMLVideoElement): Promise<File> {
  const image = await createImageBitmap(source).catch(() => { throw new Error("This picture could not be opened. Choose a JPG, PNG or WebP picture."); });
  if (Math.min(image.width, image.height) < 300) { image.close(); throw new Error("This picture is too small. Use one at least 300 pixels wide and tall."); }
  const scale = Math.min(1, LONGEST_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This picture could not be prepared");
  context.fillStyle = "#fff"; // Transparent PNG areas would otherwise turn black.
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
  if (!blob || blob.size > PHOTO_LIMIT) throw new Error("This picture could not be prepared");
  return new File([blob], "photo.jpg", { type: "image/jpeg" });
}

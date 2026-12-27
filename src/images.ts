import { imageSize } from 'image-size';

export const imageFile = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;
export const imageMime = /^image\/(png|jpeg|gif|webp|avif|bmp)$/;
export const maxWebImageBytes = 20 * 1024 * 1024;
export const imageTooLarge = '图片超过 20 MiB，请选择较小的原图。';
export const pixelLimit = '图片像素尺寸过大，请选择较小的版本。';
const invalid = '无法解码这张图片。';

// Check dimensions before allocating a full RGBA buffer, including for very
// small compressed files. Only decode allowlisted raster formats.
export function pictureInfo(bytes:Buffer) {
  let info;
  try { info=imageSize(bytes); } catch { throw Error(invalid); }
  const {width,height,type}=info;
  const mimeType='image/'+(type==='jpg'?'jpeg':type);
  if (!imageMime.test(mimeType) || !(width>0 && height>0)) throw Error(invalid);
  if (width>16384 || height>16384 || width*height>40_000_000) throw Error(pixelLimit);
  return {width,height,mimeType};
}

// The model gets a still frame for animated files. Never write the
// conversion over the source or publish it in place of the download.
export async function modelPixels(bytes:Buffer,info=pictureInfo(bytes)) {
  const {width,height,mimeType}=info;
  if (mimeType==='image/jpeg' || mimeType==='image/webp' && !bytes.includes('ANIM',0) ||
      mimeType==='image/png' && !bytes.includes('acTL',0)) return {bytes,mimeType};
  try {
    const {loadImage,createCanvas}=await import('@napi-rs/canvas');
    const image=await loadImage(bytes);
    const scale=Math.min(1,2000/width,2000/height);
    const frame=createCanvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
    frame.getContext('2d').drawImage(image,0,0,frame.width,frame.height);
    return {bytes:await frame.encode('png'),mimeType:'image/png'};
  } catch { throw Error(invalid); }
}

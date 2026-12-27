const MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_OUTPUT_DATA_URL_LEN = 140_000;

export async function compressImageToAvatarDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a valid image file (JPG, PNG, or WebP).');
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error('Image is too large (max 10 MB).');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not load the selected image.'));
    el.src = dataUrl;
  });

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable in this browser.');

  // Center-crop square DP
  const minSide = Math.min(img.width, img.height);
  const sx = Math.max(0, Math.round((img.width - minSide) / 2));
  const sy = Math.max(0, Math.round((img.height - minSide) / 2));
  ctx.fillStyle = '#0b141a';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

  let out = canvas.toDataURL('image/jpeg', 0.84);
  if (out.length > MAX_OUTPUT_DATA_URL_LEN) {
    out = canvas.toDataURL('image/jpeg', 0.68);
  }
  if (out.length > MAX_OUTPUT_DATA_URL_LEN) {
    out = canvas.toDataURL('image/jpeg', 0.52);
  }
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(out)) {
    throw new Error('Could not optimize profile photo.');
  }
  return out;
}

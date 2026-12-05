const multer = require('multer');

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const supported = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf']);
const fail = (message, status = 415) => Object.assign(new Error(message), { status });
const detectType = buffer => {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (buffer.length >= 6 && ['GIF87a','GIF89a'].includes(buffer.toString('ascii', 0, 6))) return 'image/gif';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.length >= 5 && buffer.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  if (buffer.length >= 16 && buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12);
    if (['heic','heix','hevc','hevx','heim','heis','hevm','hevs'].includes(brand)) return 'image/heic';
    if (['mif1','msf1'].includes(brand)) return 'image/heif';
  }
  return null;
};
const validateUploadedFile = file => {
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) throw fail('Choose a non-empty image or PDF.', 400);
  if (file.buffer.length > MAX_UPLOAD_BYTES) throw fail('The file is too large. Choose a file of 25 MB or less.', 413);
  const actual = detectType(file.buffer), claimed = String(file.mimetype || '').toLowerCase();
  const heifPair = ['image/heic','image/heif'].includes(actual) && ['image/heic','image/heif'].includes(claimed);
  if (!actual || !supported.has(claimed) || actual !== claimed && !heifPair)
    throw fail('The file contents do not match a supported image or PDF. Choose the original file or export it again.');
  return actual;
};
const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 4, parts: 5, fieldSize: 256, fieldNameSize: 64 },
  fileFilter: (req, file, callback) => callback(supported.has(file.mimetype) ? null : fail('Choose a supported image or PDF.'), supported.has(file.mimetype)),
}).single('file');
const safeFileUpload = (req, res, next) => parser(req, res, error => {
  if (error) {
    if (error.code === 'LIMIT_FILE_SIZE') return next(fail('The file is too large. Choose a file of 25 MB or less.', 413));
    if (error instanceof multer.MulterError) return next(fail('Upload one file with its patron information.', 400));
    return next(error);
  }
  try { validateUploadedFile(req.file); next(); } catch (validationError) { next(validationError); }
});
module.exports = { safeFileUpload, validateUploadedFile, detectType, MAX_UPLOAD_BYTES };

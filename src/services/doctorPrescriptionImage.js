const { fail } = require('../utils/careWorkflow');
const detectType = buffer => {
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  return null;
};
const MAX_IMAGE_BYTES = 1000000;
let processing = 0;
let processor;
const imageProcessor = () => {
  if (!processor) { processor = require('sharp'); processor.cache({ memory:8, files:0, items:16 }); processor.concurrency(1); }
  return processor;
};
async function preparePrescription(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) fail('Choose a prescription image.');
  if (file.buffer.length >= MAX_IMAGE_BYTES) fail('Prescription images must be below 1 MB.', 413);
  const type = detectType(file.buffer);
  if (!['image/jpeg','image/png'].includes(type) || type !== file.mimetype)
    fail('Choose a valid JPEG or PNG prescription image.', 415);
  if (processing >= 2) fail('Image processing is busy. Please retry shortly.', 503);
  processing++;
  try {
    const sharp = imageProcessor();
    const options = { limitInputPixels: 6000000, failOn: 'warning', sequentialRead: true };
    const metadata = await sharp(file.buffer, options).metadata();
    if ((metadata.pages || 1) !== 1) fail('Choose a single still prescription image.');
    let image;
    for (const quality of [82,70,58]) {
      image = await sharp(file.buffer, options).rotate().resize({ width:1600, height:2200, fit:'inside', withoutEnlargement:true })
        .flatten({background:'#ffffff'}).jpeg({ quality, progressive:true }).toBuffer();
      if (image.length < MAX_IMAGE_BYTES) break;
    }
    if (!image?.length || image.length >= MAX_IMAGE_BYTES) fail('The image could not be reduced below 1 MB. Choose a clearer or cropped image.',413);
    const thumbnail = await sharp(image, options).resize({width:160,height:160,fit:'inside',withoutEnlargement:true}).jpeg({quality:65}).toBuffer();
    if (thumbnail.length >= 100000) fail('The prescription preview could not be prepared.',503);
    return {image,thumbnail};
  } catch (error) {
    if (error.status) throw error;
    fail('This image could not be read. Choose another JPEG or PNG image.',415);
  } finally { processing--; }
}
module.exports = { preparePrescription, MAX_IMAGE_BYTES };

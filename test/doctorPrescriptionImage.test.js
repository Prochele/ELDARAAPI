const test=require('node:test'),assert=require('node:assert/strict');
const sharp=require('sharp');
const {preparePrescription,MAX_IMAGE_BYTES}=require('../src/services/doctorPrescriptionImage');
test('prescription processing sanitises and bounds image and thumbnail',async()=>{
 const buffer=await sharp({create:{width:1800,height:2400,channels:3,background:'#eeeeee'}}).jpeg().withMetadata({orientation:6}).toBuffer();
 const result=await preparePrescription({buffer,mimetype:'image/jpeg'});
 assert(result.image.length<MAX_IMAGE_BYTES);assert(result.thumbnail.length<100000);
 const full=await sharp(result.image).metadata(),thumb=await sharp(result.thumbnail).metadata();
 assert.equal(full.format,'jpeg');assert(!full.exif);assert(!full.icc);assert(full.width<=1600&&full.height<=2200);
 assert(thumb.width<=160&&thumb.height<=160);
});
test('prescription input enforces strict size/type and rejects malformed and excessive pixels',async()=>{
 await assert.rejects(preparePrescription({buffer:Buffer.alloc(MAX_IMAGE_BYTES),mimetype:'image/jpeg'}),e=>e.status===413);
 await assert.rejects(preparePrescription({buffer:Buffer.from('%PDF-test'),mimetype:'image/jpeg'}),e=>e.status===415);
 const png=await sharp({create:{width:8,height:8,channels:3,background:'#fff'}}).png().toBuffer();
 await assert.rejects(preparePrescription({buffer:png,mimetype:'image/jpeg'}),e=>e.status===415);
 await assert.rejects(preparePrescription({buffer:Buffer.from([255,216,255,0]),mimetype:'image/jpeg'}),e=>e.status===415);
 const large=await sharp({create:{width:4000,height:4000,channels:3,background:'#fff'}}).png().toBuffer();
 assert(large.length<MAX_IMAGE_BYTES);await assert.rejects(preparePrescription({buffer:large,mimetype:'image/png'}),e=>e.status===415);
});
test('prescription cleanup cannot target existing medicine photo keys',()=>{
 const {validKey}=require('../src/services/doctorPrescriptionStorage');
 assert(validKey('pta/1/doctor-prescriptions/1/00000000-0000-4000-8000-000000000001/image.jpg'));
 assert(!validKey('pta/1/00000000-0000-4000-8000-000000000001.jpg'));
 assert(!validKey('pta/1/doctor-prescriptions/../../image.jpg'));
});

const service = require('../services/vitals.service');

exports.insertVitals = async (req, res, next) => {
    try {

        const result = await service.insertVitals({...req.body,createdBy:req.user.UserID});

        res.json(result);
    } catch (err) {
        console.error("VITALS ERROR:", err);
        next(err);
    }
};

exports.getVitals = async (req, res, next) => {
    try {
        const result = await service.getVitals(req.query);
        res.json(result);
    } catch (err) {
        next(err);
    }
};

exports.metadataSupport = async (req,res,next) => {
    try {res.set('Cache-Control','no-store').json({success:true,data:await service.metadataSupport()});}
    catch {res.status(503).set('Cache-Control','no-store').json({success:false,message:'Record-date support is temporarily unavailable.'});}
};

const db = require('../config/db');
const { createRecordMetadataService, utcISO } = require('../services/recordMetadata.service');
const metadata = createRecordMetadataService({pool:db});
exports.metadataSupport = () => metadata.capabilities();

exports.insertVitals = data => metadata.insertVitals(data);

exports.getVitals = async (query) => {

    const pageNumber = parseInt(query.pageNumber) || 1;
    const pageSize = parseInt(query.pageSize) || 5;

    const [rows] = await db.execute(
        `CALL sp_get_vitals(?, ?, ?, ?, ?)`,
        [
            query.patronId,
            query.fromDate || null,
            query.toDate || null,
            pageNumber,
            pageSize
        ]
    );

    const data = rows[0];
    const totalCount = rows[1][0].TotalCount;

    const details = await metadata.vitalDetails(data.map(item => item.VitalId), query.patronId);
    const formattedData = data.map(item => ({
        measuredAt: utcISO(details.find(detail => Number(detail.VitalId) === Number(item.VitalId))?.MeasuredAtUTC),
        savedAt: utcISO(details.find(detail => Number(detail.VitalId) === Number(item.VitalId))?.RecordedAt),
        vitalId: item.VitalId,
        date: new Date(item.RecordedAt).toLocaleDateString('en-GB'),
        time: new Date(item.RecordedAt).toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        }),
        temperature: item.Temperature ? Number(item.Temperature) : null,
        bloodPressure: item.SystolicBP && item.DiastolicBP
            ? `${item.SystolicBP}/${item.DiastolicBP}`
            : null,
        pulse: item.Pulse,
        bloodSugar: item.BloodSugar ? Number(item.BloodSugar) : null,
        oxygenSaturation: item.OxygenSaturation ? Number(item.OxygenSaturation) : null,
        heartRate: item.HeartRate,
        respiratoryRate: item.RespiratoryRate
    }));

    return {
        data: formattedData,
        pagination: {
            pageNumber,
            pageSize,
            totalCount,
            totalPages: Math.ceil(totalCount / pageSize)
        }
    };
};

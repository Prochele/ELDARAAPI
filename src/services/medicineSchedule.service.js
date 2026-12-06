// const medicineScheduleRepository = require('../repositories/medicineSchedule.repository');
// const { getSignedFileUrl } = require('../utils/s3.util');

// const getMedicineSchedule = async (patronId) => {

//   const result = await medicineScheduleRepository.getMedicineSchedule(patronId);

//   const data = await Promise.all(
//     result.map(async (item) => {
//       let imageUrl = null;

//       if (item.ImageKey) {
//         console.log("S3 KEY:", item.ImageKey);
//         imageUrl = await getSignedFileUrl(item.ImageKey);
//         console.log("SIGNED URL:", imageUrl);
//       }

//       // return {
//       //   ...item,
//       //   // FromDate: item.FromDate ? item.FromDate.toISOString().split('T')[0] : null,
//       //   // ToDate: item.ToDate ? item.ToDate.toISOString().split('T')[0] : null,
//       //   FromDate: item.FromDate,
//       //   ToDate: item.ToDate,
//       //   imageUrl
//       // };
//     })
//   );

//   return data;
// };

// const deleteMedicine = async (medicineId) => {
//   return await medicineScheduleRepository.deleteMedicine(medicineId);
// };

// module.exports = {
//   getMedicineSchedule,
//   deleteMedicine
// };

const medicineScheduleRepository = require('../repositories/medicineSchedule.repository');
const { getSignedFileUrl } = require('../utils/s3.util');

const getMedicineSchedule = async (patronId) => {
  // 1. Fetch raw data from the database
  const result = await medicineScheduleRepository.getMedicineSchedule(patronId);

  // 2. Process the results asynchronously to handle S3 signatures and date parsing
  const data = await Promise.all(
    result.map(async (item) => {
      let imageUrl = null;

      // Handle image retrieval if a key exists
      if (item.ImageKey) {
        try {
          imageUrl = await getSignedFileUrl(item.ImageKey,{fileId:item.FileId,medicineId:item.MedicineId,patronId});
        } catch (e) {
          require('../utils/logger.util').error('Medicine file link unavailable', require('../utils/logger.util').safeError(e));
        }
      } else if (item.FileId) {
        // Fallback for direct API file viewing if used
        imageUrl = `https://eldaraapi-production.up.railway.app/api/file/view/${item.FileId}`;
      }
      const formatDate = (date) => {
        try {
          if (!date) return null;

          // The procedure returns DD-MM-YYYY. Date(string) swaps ambiguous days/months.
          if (typeof date === 'string') {
            const displayDate = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(date);
            if (displayDate) {
              return `${displayDate[3]}-${displayDate[2]}-${displayDate[1]}`;
            }
            const isoDate = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(date);
            return isoDate ? isoDate[1] : date;
          }
          if (date instanceof Date && !isNaN(date.getTime())) {
            return date.toISOString().split('T')[0];
          }
          return date;
        } catch {
          return date;
        }
      };
      // ✅ FIX: Ensure we RETURN the object and format dates safely
      return {
        ...item,
        FromDate: formatDate(item.FromDate),
        ToDate: formatDate(item.ToDate),
        imageUrl
      };
    })
  );

  return data; // Return the full processed list to the controller
};

const deleteMedicine = async (medicineId) => {
  return await medicineScheduleRepository.deleteMedicine(medicineId);
};

module.exports = {
  getMedicineSchedule,
  deleteMedicine
};

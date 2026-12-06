-- Prepared correction for future legacy signups only. Existing entitlements stay untouched.
-- Body based on the canonical schema; review current routine/DEFINER before approved rollout.
DROP PROCEDURE IF EXISTS sp_user_signup;
DELIMITER ;;
CREATE PROCEDURE `sp_user_signup`(
    IN p_FirstName        VARCHAR(100),
    IN p_LastName         VARCHAR(100),
    IN p_MobileNumber     VARCHAR(15),
    IN p_EmailID          VARCHAR(150),
    IN p_GenderID         INT,
    IN p_DOB			  DATE,

    -- Geo Inputs
    IN p_CountryID        INT,
    IN p_ProvinceID       INT,
    IN p_DistrictID       INT,
    IN p_CityID           INT,
    IN p_AreaID           INT,

    IN p_PlanID           INT,
    IN p_CreatedBy        BIGINT
)
BEGIN
    DECLARE v_MemberGroupID BIGINT;
    DECLARE v_UserID BIGINT;
    DECLARE v_GeoMappingID INT;
    DECLARE v_Now DATETIME;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    SET v_Now = UTC_TIMESTAMP();

    START TRANSACTION;

    /* 1️⃣ Fetch GeoMappingID */

    SELECT GeoMappingID
    INTO v_GeoMappingID
    FROM GeoMappingDetails
    WHERE CountryID  = p_CountryID
      AND ProvinceID = p_ProvinceID
      AND DistrictID = p_DistrictID
      AND CityID     = p_CityID
      AND AreaID     = p_AreaID
    LIMIT 1;

    IF v_GeoMappingID IS NULL THEN
        ROLLBACK;
        SELECT 0 AS IsSuccess, 'Invalid Geo Mapping' AS Message;
    ELSE

        /* New monthly plan; existing account dates are not changed. */

        INSERT INTO MemberGroupMaster (
            GroupName,
            PlanID,
            PlanStartDate,
            PlanEndDate,
            IsPlanActive,
            AutoRenewal,
            IsActive,
            CreatedBy,
            CreatedDate
        )
        VALUES (
            CONCAT(p_FirstName, ' ', p_LastName, ' Group'),
            p_PlanID,
            v_Now,
            IF((SELECT MonthlyPrice FROM PlanMaster WHERE PlanID=p_PlanID)>0,
              CONVERT_TZ(DATE_ADD(CONVERT_TZ(v_Now,'+00:00','+05:30'), INTERVAL 1 MONTH),'+05:30','+00:00'),NULL),
            1,
            0,
            1,
            p_CreatedBy,
            v_Now
        );

        SET v_MemberGroupID = LAST_INSERT_ID();


        /* 3️⃣ Create User (StatusID = 1 default) */

        INSERT INTO UserMaster (
            FirstName,
            LastName,
            MobileNumber,
            EmailID,
            GenderID,
            DOB,
            StatusID,
            GeoMappingID,
            MemberGroupID,
            CreatedOn
        )
        VALUES (
            p_FirstName,
            p_LastName,
            p_MobileNumber,
            p_EmailID,
            p_GenderID,
            p_DOB,
            1,                     -- Default StatusID
            v_GeoMappingID,
            v_MemberGroupID,
            v_Now
        );

        SET v_UserID = LAST_INSERT_ID();


        /* 4️⃣ Map Role (RoleID = 2 default) */

        INSERT INTO UserRoleMapping (
            UserID,
            RoleID,
            IsActive,
            CreatedOn
        )
        SELECT
			v_UserID,
			CASE
				WHEN pm.PlanCode = 'CT_PRO' THEN 3  -- CT
				ELSE 2                              -- PTA
			END,
			1,
			v_Now
		FROM PlanMaster pm
		WHERE pm.PlanID = p_PlanID;

        COMMIT;

        SELECT 1 AS IsSuccess,
               v_UserID AS UserID,
               v_MemberGroupID AS MemberGroupID;

    END IF;

END ;;
DELIMITER ;

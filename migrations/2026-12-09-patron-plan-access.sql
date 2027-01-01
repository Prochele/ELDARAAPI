-- Registered patron allowances exclude the account owner's Self.
-- Apply before the companion API/app change; no customer records are deleted.
CREATE TABLE IF NOT EXISTS PatronPlanSelection (
    MemberGroupID BIGINT NOT NULL PRIMARY KEY,
    PatronIDs JSON NOT NULL,
    UpdatedAt DATETIME(3) NOT NULL
);

UPDATE PlanMaster SET MaxPTProfiles=CASE PlanCode
    WHEN 'BASIC' THEN 0 WHEN 'STANDARD' THEN 2 WHEN 'PREMIUM' THEN 5 END
WHERE PlanCode IN ('BASIC','STANDARD','PREMIUM');

-- Compatibility protection for older API clients of the stored procedures.
DELIMITER $$

DROP PROCEDURE IF EXISTS sp_create_patron $$

CREATE PROCEDURE sp_create_patron
(
    IN p_PTAUserID        BIGINT,
    IN p_FirstName        VARCHAR(100),
    IN p_LastName         VARCHAR(100),
    IN p_MobileNumber     VARCHAR(15),
    IN p_EmailID          VARCHAR(150),
    IN p_GenderID         INT,
	IN p_dob			  DATE,
    IN p_CountryID        INT,
    IN p_ProvinceID       INT,
    IN p_DistrictID       INT,
    IN p_CityID           INT,
    IN p_AreaID           INT
)

proc: BEGIN

    DECLARE v_GeoMappingID INT;
    DECLARE v_MemberGroupID BIGINT;
    DECLARE v_PlanID INT;
    DECLARE v_MaxPTProfiles INT;
    DECLARE v_PlanCode VARCHAR(50);
    DECLARE v_MonthlyPrice DECIMAL(10,2);
    DECLARE v_PlanEndDate DATETIME;
    DECLARE v_PTCount INT;
    DECLARE v_UserID BIGINT;
    DECLARE v_RoleID INT;
    DECLARE v_StatusID INT DEFAULT 1;
    DECLARE v_Now DATETIME;

    SET v_Now = NOW();

    SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
    START TRANSACTION;

    -- Step 1 Validate PTA User
    IF NOT EXISTS (
        SELECT 1
        FROM UserRoleMapping UR
        JOIN RoleMaster RM ON RM.RoleID = UR.RoleID
        WHERE UR.UserID = p_PTAUserID
        AND RM.RoleCode = 'PTA'
        AND UR.IsActive = 1
    ) THEN

        ROLLBACK;
        SELECT 0 AS IsSuccess, 'Invalid PTA user' AS Message;
        LEAVE proc;

    END IF;

    -- Step 2 Get PTA MemberGroup
    SELECT MemberGroupID
    INTO v_MemberGroupID
    FROM UserMaster
    WHERE UserID = p_PTAUserID
    LIMIT 1;

    IF v_MemberGroupID IS NULL THEN

        ROLLBACK;
        SELECT 0 AS IsSuccess, 'PTA not mapped to any Member Group' AS Message;
        LEAVE proc;

    END IF;

    -- Step 3 Get Plan Details
    SELECT PlanID, PlanEndDate
    INTO v_PlanID, v_PlanEndDate
    FROM MemberGroupMaster
    WHERE MemberGroupID = v_MemberGroupID
    LIMIT 1 FOR UPDATE;

    SELECT PlanCode, MonthlyPrice
    INTO v_PlanCode, v_MonthlyPrice
    FROM PlanMaster
    WHERE PlanID = v_PlanID
    LIMIT 1;

    SET v_MaxPTProfiles = CASE v_PlanCode WHEN 'BASIC' THEN 0 WHEN 'STANDARD' THEN 2 WHEN 'PREMIUM' THEN 5 ELSE 0 END;
    IF v_MonthlyPrice > 0 AND (v_PlanEndDate IS NULL OR v_PlanEndDate <= UTC_TIMESTAMP()) THEN
        SET v_MaxPTProfiles = 0;
    END IF;

    -- Step 4 Count Existing PT (the owner's Self never consumes a slot)
    SELECT COUNT(DISTINCT U.UserID)
    INTO v_PTCount
    FROM UserMaster U
    JOIN UserRoleMapping UR ON UR.UserID = U.UserID
    JOIN RoleMaster RM ON RM.RoleID = UR.RoleID
    WHERE U.MemberGroupID = v_MemberGroupID
    AND RM.RoleCode = 'PT'
    AND U.UserID <> p_PTAUserID
    AND U.StatusID = 1
	AND UR.IsActive = 1;

    IF v_PTCount >= v_MaxPTProfiles THEN

        ROLLBACK;
        SELECT 0 AS IsSuccess, 'Plan PT limit reached' AS Message;
        LEAVE proc;

    END IF;

    -- Step 5 Validate Geo Mapping
    SELECT GeoMappingID
    INTO v_GeoMappingID
    FROM GeoMappingDetails
    WHERE CountryID  = p_CountryID
    AND ProvinceID   = p_ProvinceID
    AND DistrictID   = p_DistrictID
    AND CityID       = p_CityID
    AND AreaID       = p_AreaID
    LIMIT 1;

    IF v_GeoMappingID IS NULL THEN

        ROLLBACK;
        SELECT 0 AS IsSuccess, 'Invalid Geo Mapping' AS Message;
        LEAVE proc;

    END IF;

    -- Step 6 Check Duplicate Mobile
    IF EXISTS (
        SELECT 1 FROM UserMaster
        WHERE MobileNumber = p_MobileNumber
    ) THEN

        ROLLBACK;
        SELECT 0 AS IsSuccess, 'Mobile number already exists' AS Message;
        LEAVE proc;

    END IF;

    -- Step 7 Check Duplicate Email
    IF EXISTS (
        SELECT 1 FROM UserMaster
        WHERE EmailID = p_EmailID
    ) THEN

        ROLLBACK;
        SELECT 0 AS IsSuccess, 'Email already exists' AS Message;
        LEAVE proc;

    END IF;

    -- Step 8 Create Patron User
    INSERT INTO UserMaster
    (
        FirstName,
        LastName,
        MobileNumber,
        EmailID,
        GenderID,
        dob,
        StatusID,
        GeoMappingID,
        MemberGroupID,
        CreatedOn
    )
    VALUES
    (
        p_FirstName,
        p_LastName,
        p_MobileNumber,
        p_EmailID,
        p_GenderID,
        p_dob,
        v_StatusID,
        v_GeoMappingID,
        v_MemberGroupID,
        v_Now
    );

    SET v_UserID = LAST_INSERT_ID();

    -- Step 9 Get PT RoleID
    SELECT RoleID
    INTO v_RoleID
    FROM RoleMaster
    WHERE RoleCode = 'PT'
    LIMIT 1;

    -- Step 10 Assign PT Role
    INSERT INTO UserRoleMapping
    (
        UserID,
        RoleID,
        IsActive,
        CreatedOn
    )
    VALUES
    (
        v_UserID,
        v_RoleID,
        1,
        v_Now
    );

    IF v_PlanCode = 'STANDARD' THEN
        UPDATE PatronPlanSelection SET PatronIDs=JSON_ARRAY_APPEND(PatronIDs,'$',v_UserID),UpdatedAt=UTC_TIMESTAMP(3)
        WHERE MemberGroupID=v_MemberGroupID;
    END IF;

    COMMIT;

    SELECT
        1 AS IsSuccess,
        v_UserID AS PatronUserID,
        'Patron created successfully' AS Message;

END $$

DELIMITER ;
DELIMITER $$
DROP PROCEDURE IF EXISTS sp_check_patron_limit $$
CREATE PROCEDURE sp_check_patron_limit(IN p_user_id INT)
BEGIN
    DECLARE v_count INT DEFAULT 0;
    DECLARE v_limit INT DEFAULT 0;
    DECLARE v_group BIGINT;
    SELECT U.MemberGroupID, CASE
      WHEN P.MonthlyPrice>0 AND (G.PlanEndDate IS NULL OR G.PlanEndDate<=UTC_TIMESTAMP()) THEN 0
      WHEN P.PlanCode='STANDARD' THEN 2 WHEN P.PlanCode='PREMIUM' THEN 5 ELSE 0 END
      INTO v_group,v_limit FROM UserMaster U JOIN MemberGroupMaster G ON G.MemberGroupID=U.MemberGroupID
      JOIN PlanMaster P ON P.PlanID=G.PlanID WHERE U.UserID=p_user_id AND U.StatusID=1 LIMIT 1;
    SELECT COUNT(DISTINCT U.UserID) INTO v_count FROM UserMaster U
      WHERE U.MemberGroupID=v_group AND U.UserID<>p_user_id AND U.StatusID=1
      AND EXISTS(SELECT 1 FROM UserRoleMapping M JOIN RoleMaster R ON R.RoleID=M.RoleID
        WHERE M.UserID=U.UserID AND M.IsActive=1 AND R.RoleCode='PT');
    SELECT v_count AS PatronCount,v_limit AS PatronLimit,(v_count>=v_limit) AS LimitReached;
END $$
DELIMITER ;

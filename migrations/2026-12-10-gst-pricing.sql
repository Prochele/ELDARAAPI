-- Additive migration; deployment approval required. Do NOT change PlanMaster
-- prices: MonthlyPrice remains the price before GST. No historical backfill.
-- Apply after 2026-12-03-india-billing.sql and creation of PaymentTransaction.
SET @gst_sql = IF(EXISTS(SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='BillingIntent' AND COLUMN_NAME='PricingJSON'), 'SELECT 1', 'ALTER TABLE BillingIntent ADD COLUMN PricingJSON JSON NULL');
PREPARE gst_stmt FROM @gst_sql; EXECUTE gst_stmt; DEALLOCATE PREPARE gst_stmt;
SET @gst_sql = IF(EXISTS(SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='BillingPurchase' AND COLUMN_NAME='PricingJSON'), 'SELECT 1', 'ALTER TABLE BillingPurchase ADD COLUMN PricingJSON JSON NULL');
PREPARE gst_stmt FROM @gst_sql; EXECUTE gst_stmt; DEALLOCATE PREPARE gst_stmt;
SET @gst_sql = IF(NOT EXISTS(SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='PaymentTransaction') OR EXISTS(SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='PaymentTransaction' AND COLUMN_NAME='PricingJSON'), 'SELECT 1', 'ALTER TABLE PaymentTransaction ADD COLUMN PricingJSON JSON NULL');
PREPARE gst_stmt FROM @gst_sql; EXECUTE gst_stmt; DEALLOCATE PREPARE gst_stmt;
CREATE TABLE IF NOT EXISTS BillingInvoiceSequence (
  FiscalYear CHAR(4) PRIMARY KEY,
  NextNumber BIGINT UNSIGNED NOT NULL
);
CREATE TABLE IF NOT EXISTS BillingTaxInvoice (
  PaymentKey VARCHAR(80) PRIMARY KEY,
  InvoiceNumber VARCHAR(16) NOT NULL UNIQUE
);

// src/utils/email.util.js

const { SESClient, SendEmailCommand } = require("@aws-sdk/client-ses");

const sesClient = new SESClient({
    region: process.env.AWS_REGION,
});

const INVOICE_SOURCE_EMAIL = process.env.INVOICE_FROM_EMAIL || "info@prochele.com";
const INVOICE_SOURCE_NAME = "Prochele Software Solutions Private Limited";
const INVOICE_SOURCE = `${INVOICE_SOURCE_NAME} <${INVOICE_SOURCE_EMAIL}>`;

const COMPANY_DETAILS = {
    name: INVOICE_SOURCE_NAME,
    cin: "U62013TN2025PTC184448",
    pan: "AAQCP1913L",
    tan: "CHEP29478B",
    phone: "+919043592910",
    email: INVOICE_SOURCE_EMAIL,
    address: "264, Door No: F/22, F-Block, 2nd Main Road Anna Nagar, Anna Nagar East, Perambur Purasawalkam, Chennai - 600102, Tamil Nadu",
};

const escapeHtml = (value) =>
    String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

const formatCurrency = (amountPaise, currency) => {
    const amount = Number(amountPaise || 0) / 100;
    return `${currency || "INR"} ${amount.toFixed(2)}`;
};

exports.sendOtpEmail = async (toEmail, otp, expiry) => {

    const params = {
        Destination: {
            ToAddresses: [toEmail]
        },
        Message: {
            Body: {
                Html: {
                    Charset: "UTF-8",
                    Data: `
                        <h3>ELDARA Login OTP</h3>
                        <p>Your OTP is:</p>
                        <h2>${otp}</h2>
                        <p>This OTP will expire at ${expiry}</p>
                        <br/>
                        <p>If you did not request this login, please ignore this email.</p>
                    `
                }
            },
            Subject: {
                Charset: "UTF-8",
                Data: "ELDARA Login OTP"
            }
        },
        Source: INVOICE_SOURCE_EMAIL
    };

    const command = new SendEmailCommand(params);

    return await sesClient.send(command);
};

const buildPlanInvoiceEmail = (invoice) => {
    if (!invoice?.toEmail) {
        throw new Error("Invoice email recipient is required");
    }

    const invoiceNumber = invoice.invoiceNumber || `INV-${invoice.paymentTransactionId}`;
    const customerName = `${invoice.firstName || ""} ${invoice.lastName || ""}`.trim() || "Customer";
    const planName = invoice.planName || "ELDARA Plan";
    const paymentDate = invoice.paymentDate
        ? new Date(invoice.paymentDate).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })
        : new Date().toLocaleDateString("en-IN");
    const amountText = formatCurrency(invoice.amountPaise, invoice.currency);
    const price = require('../billing/pricing').validate(invoice.pricing, invoice.amountPaise);
    if (price) {
        require('../billing/pricing').assertInvoiceReady(price);
        if (!/^E\d{4}-\d{9}$/.test(invoiceNumber)) throw new Error('A GST invoice number is required');
    }
    const amountRow = (label, amount) => `<tr><td style="border:1px solid #d9e2ec;padding:10px;">${escapeHtml(label)}</td><td style="border:1px solid #d9e2ec;padding:10px;text-align:right;">${escapeHtml(formatCurrency(amount, invoice.currency))}</td></tr>`;
    const taxRows = !price ? '' : price.taxType === 'CGST_SGST'
        ? amountRow('CGST (9%)', Math.floor(price.taxPaise / 2)) + amountRow('SGST (9%)', price.taxPaise - Math.floor(price.taxPaise / 2))
        : amountRow('IGST (18%)', price.taxPaise);

    const params = {
        Destination: {
            ToAddresses: [invoice.toEmail]
        },
        Message: {
            Body: {
                Html: {
                    Charset: "UTF-8",
                    Data: `
                        <div style="font-family: Arial, sans-serif; color: #1f2933; line-height: 1.5; max-width: 720px;">
                            <h2 style="margin-bottom: 4px;">${price ? 'Tax Invoice' : 'Payment Invoice'}</h2>
                            <p style="margin-top: 0;">Thank you for choosing ELDARA.</p>

                            <table style="width: 100%; border-collapse: collapse; margin: 18px 0;">
                                <tr>
                                    <td style="vertical-align: top; width: 55%;">
                                        <strong>${escapeHtml(COMPANY_DETAILS.name)}</strong><br/>
                                        ${escapeHtml(price?.merchant?.address || COMPANY_DETAILS.address)}<br/>
                                        Phone: ${escapeHtml(COMPANY_DETAILS.phone)}<br/>
                                        Email: ${escapeHtml(COMPANY_DETAILS.email)}<br/>
                                        CIN: ${escapeHtml(COMPANY_DETAILS.cin)}<br/>
                                        PAN: ${escapeHtml(COMPANY_DETAILS.pan)}<br/>
                                        TAN: ${escapeHtml(COMPANY_DETAILS.tan)}
                                        ${price ? `<br/>GSTIN: ${escapeHtml(price.merchant.gstin)}<br/>SAC: ${escapeHtml(price.sac)}<br/>Place of supply: ${escapeHtml(price.placeOfSupply)}` : ""}
                                    </td>
                                    <td style="vertical-align: top; text-align: right;">
                                        <strong>Invoice No:</strong> ${escapeHtml(invoiceNumber)}<br/>
                                        <strong>Invoice Date:</strong> ${escapeHtml(paymentDate)}<br/>
                                        <strong>Payment ID:</strong> ${escapeHtml(invoice.paymentId || "-")}<br/>
                                        <strong>Order ID:</strong> ${escapeHtml(invoice.orderId || "-")}
                                    </td>
                                </tr>
                            </table>

                            <h3 style="margin-bottom: 6px;">Bill To</h3>
                            <p style="margin-top: 0;">
                                ${escapeHtml(customerName)}<br/>
                                ${escapeHtml(invoice.toEmail)}<br/>
                                ${invoice.mobileNumber ? `Phone: ${escapeHtml(invoice.mobileNumber)}` : ""}
                            </p>

                            <table style="width: 100%; border-collapse: collapse; margin-top: 18px;">
                                <thead>
                                    <tr>
                                        <th style="border: 1px solid #d9e2ec; padding: 10px; text-align: left;">Description</th>
                                        <th style="border: 1px solid #d9e2ec; padding: 10px; text-align: right;">Amount</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    <tr>
                                        <td style="border: 1px solid #d9e2ec; padding: 10px;">${escapeHtml(planName)}</td>
                                        <td style="border: 1px solid #d9e2ec; padding: 10px; text-align: right;">${escapeHtml(price ? formatCurrency(price.basePaise, invoice.currency) : amountText)}</td>
                                    </tr>
                                    ${taxRows}
                                    <tr>
                                        <td style="border: 1px solid #d9e2ec; padding: 10px; text-align: right;"><strong>Total Paid</strong></td>
                                        <td style="border: 1px solid #d9e2ec; padding: 10px; text-align: right;"><strong>${escapeHtml(amountText)}</strong></td>
                                    </tr>
                                </tbody>
                            </table>

                            <p style="margin-top: 20px;">This is a system-generated invoice for your successful ELDARA plan payment.</p>
                        </div>
                    `
                }
            },
            Subject: {
                Charset: "UTF-8",
                Data: `ELDARA Plan Invoice - ${invoiceNumber}`
            }
        },
        Source: INVOICE_SOURCE
    };

    return params;
};
exports.buildPlanInvoiceEmail = buildPlanInvoiceEmail;
exports.sendPlanInvoiceEmail = async invoice => sesClient.send(new SendEmailCommand(buildPlanInvoiceEmail(invoice)));

exports.sendRenewalEmail = async ({ EmailID, FirstName, PlanName, PlanEndDate }) => {
    const expiry = new Date(PlanEndDate).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric',
        hour: '2-digit', minute: '2-digit',
    });
    const text = `Dear ${FirstName || 'ELDARA user'},\n\nYour ELDARA ${PlanName} plan expires on ${expiry} IST.\n\nTo renew, open ELDARA, go to the menu, choose Change Plan, and select Renew plan. You can pay through Google Play or Razorpay as offered in the app. Renewal is manual; you will not be charged automatically.\n\nRenewal becomes available after expiry. Each renewal provides one calendar month of access; no automatic payment is taken. After expiry, login and free features remain available and your existing health records are retained. Paid features become available again after renewal.\n\nIf you have already renewed, check your updated expiry date in ELDARA.\n\nRegards,\nThe ELDARA Team\nPROCHELE SOFTWARE SOLUTIONS PRIVATE LIMITED\ninfo@prochele.com`;
    return sesClient.send(new SendEmailCommand({
        Source: INVOICE_SOURCE,
        Destination: { ToAddresses: [EmailID] },
        Message: {
            Subject: { Charset: 'UTF-8', Data: 'Your ELDARA plan renewal reminder' },
            Body: { Text: { Charset: 'UTF-8', Data: text } },
        },
    }));
};

const buildCareReportEmail = ({ reportId, submittedAt, reason, portalUrl = '' }) => {
    if (!/^[1-9]\d{0,18}$/.test(String(reportId)) || typeof reason !== 'string' || !reason.trim() || reason.length > 1000)
        throw new Error('A valid report ID and reason are required');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(String(submittedAt)) || !Number.isFinite(Date.parse(submittedAt)))
        throw new Error('A valid report submission time is required');
    if (portalUrl) {
        const url = new URL(portalUrl);
        if (url.protocol !== 'https:' || url.username || url.password)
            throw new Error('The administrator portal link must use HTTPS without credentials');
    }
    const time = new Date(submittedAt).toLocaleString('en-GB', {
        timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    const instructions = `Open your ELDARA administrator portal, select Caretaker Reports and review report #${reportId}.`;
    return {
        Source: INVOICE_SOURCE,
        Destination: { ToAddresses: ['info@prochele.com'] },
        Message: {
            Subject: { Charset: 'UTF-8', Data: `ELDARA: new conversation report #${reportId}` },
            Body: {
                Text: { Charset: 'UTF-8', Data: `A new conversation report is ready for review.\n\nReport ID: ${reportId}\nSubmitted: ${time} IST\n\nReason supplied by the user:\n${reason}\n\n${instructions}${portalUrl ? '\n' + portalUrl : ''}` },
                Html: { Charset: 'UTF-8', Data: `<div style="font-family:Poppins,Arial,sans-serif;color:#22324A;line-height:1.6;max-width:640px">
                    <h2 style="color:#155BC4">New conversation report</h2>
                    <p><strong>Report ID:</strong> ${escapeHtml(reportId)}<br><strong>Submitted:</strong> ${escapeHtml(time)} IST</p>
                    <h3>Reason supplied by the user</h3><div style="white-space:pre-wrap;padding:16px;background:#EDF3FB;border-left:3px solid #155BC4">${escapeHtml(reason)}</div>
                    <p>${escapeHtml(instructions)}</p>${portalUrl ? `<p><a href="${escapeHtml(portalUrl)}">Open administrator portal</a></p>` : ''}
                </div>` },
            },
        },
    };
};
exports.buildCareReportEmail = buildCareReportEmail;
exports.sendCareReportEmail = async (report, client = sesClient) => {
    const command = new SendEmailCommand(buildCareReportEmail(report));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    timer.unref();
    try { return await client.send(command, { abortSignal: controller.signal }); }
    finally { clearTimeout(timer); }
};

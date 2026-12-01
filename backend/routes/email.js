import express from 'express';
import { sendInvoiceEmail, sendInvoiceEmailMultiFormat, sendReminderEmail, testEmailConnection } from '../services/emailService.js';
import logger from '../utils/logger.js';
import { requireCompanyReadiness } from '../middleware/companyReadiness.js';
import { query } from '../database.js';
import {
  MailGuardError,
  checkDocumentContent,
  decodeBase64,
  invoiceMailData,
  normaliseRecipients,
  safeAttachments,
  safeCustomText,
  takeWorkspaceMailQuota,
} from '../utils/mailGuard.js';

const ALLOWED_FORMATS = new Set(['zugferd', 'xrechnung', 'standard']);

function guardFailure(res, error) {
  if (!(error instanceof MailGuardError)) return false;
  res.status(error.status).json({ success: false, message: error.message });
  return true;
}

function currentWorkspaceId(req) {
  return req.auth?.workspaceId || req.auth?.workspace?.id || null;
}

const router = express.Router();

// Test email configuration
router.get('/test', async (req, res) => {
  try {
    const result = await testEmailConnection();
    res.json(result);
  } catch (error) {
    res.status(500).json({ 
      success: false, 
      message: 'Fehler beim Testen der E-Mail-Konfiguration',
      error: error.message 
    });
  }
});

// Send invoice via email with multiple formats
router.post('/send-invoice-multi', requireCompanyReadiness, async (req, res) => {
  try {
    const { customerEmails, invoiceFormats, invoiceData, customText, attachments } = req.body;
    
    if (!customerEmails || !Array.isArray(customerEmails) || customerEmails.length === 0 || !invoiceFormats || !Array.isArray(invoiceFormats) || !invoiceData) {
      return res.status(400).json({ 
        success: false, 
        message: 'Fehlende Parameter: customerEmails (Array), invoiceFormats und invoiceData sind erforderlich' 
      });
    }

    const recipients = normaliseRecipients(customerEmails);
    if (invoiceFormats.length > 2 || invoiceFormats.some(item => !ALLOWED_FORMATS.has(item?.format))) {
      throw new MailGuardError('Unbekanntes Rechnungsformat.');
    }
    const storedInvoice = await invoiceMailData(query, invoiceData);
    const text = safeCustomText(customText);
    const processedFormats = invoiceFormats.map(({ format, content }) => ({
      format,
      content: checkDocumentContent(decodeBase64(content, 'Die Rechnung'), { allowXml: format === 'xrechnung' }),
    }));
    const processedAttachments = safeAttachments(attachments);
    takeWorkspaceMailQuota(currentWorkspaceId(req), recipients.length);

    const companyResult = await query("SELECT primary_color, secondary_color, locale, number_format, currency, date_format, time_format FROM company WHERE workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid");
    const companySettings = companyResult.rows[0] || { primary_color: '#2563eb', secondary_color: '#64748b', locale: 'de-DE', number_format: 'european', currency: 'EUR', date_format: 'DD.MM.YYYY', time_format: '24h' };

    // Send to all recipients
    const results = [];
    for (const email of recipients) {
      try {
        const result = await sendInvoiceEmailMultiFormat(email, processedFormats, storedInvoice, text, processedAttachments, companySettings);
        results.push({ email, success: true, messageId: result.messageId,
          copyRecipient: result.copyRecipient, copyAccepted: result.copyAccepted, warning: result.warning });
      } catch (error) {
        logger.error(`Error sending to ${email}:`, error);
        results.push({ email, success: false, error: error.message });
      }
    }

    const successCount = results.filter(r => r.success).length;
    const failureCount = results.filter(r => !r.success).length;
    const warnings = [...new Set(results.flatMap(result => result.warning ? [result.warning] : []))];
    if (failureCount) warnings.push(`${failureCount} Empfänger konnten nicht angeschrieben werden. Bitte den Versandverlauf prüfen.`);

    res.json({
      success: successCount > 0,
      message: `Rechnung versendet: ${successCount} erfolgreich, ${failureCount} fehlgeschlagen`,
      results,
      successCount,
      failureCount,
      ...(warnings.length ? { warning: warnings.join(' ') } : {})
    });
    
  } catch (error) {
    if (guardFailure(res, error)) return;
    logger.error('Fehler beim E-Mail-Versand:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Fehler beim E-Mail-Versand',
      error: error.message 
    });
  }
});

// Send invoice via email
router.post('/send-invoice', requireCompanyReadiness, async (req, res) => {
  try {
    const { customerEmail, invoicePDF, invoiceData, format = 'standard', customText, attachments } = req.body;
    
    if (!customerEmail || !invoicePDF || !invoiceData) {
      return res.status(400).json({ 
        success: false, 
        message: 'Fehlende Parameter: customerEmail, invoicePDF und invoiceData sind erforderlich' 
      });
    }

    if (!ALLOWED_FORMATS.has(format)) throw new MailGuardError('Unbekanntes Rechnungsformat.');
    const [recipient] = normaliseRecipients([customerEmail], { max: 1 });
    const storedInvoice = await invoiceMailData(query, invoiceData);
    const text = safeCustomText(customText);
    const pdfBuffer = checkDocumentContent(decodeBase64(invoicePDF, 'Die Rechnung'), { allowXml: format === 'xrechnung' });
    const processedAttachments = safeAttachments(attachments);
    takeWorkspaceMailQuota(currentWorkspaceId(req), 1);

    const companyResult = await query("SELECT primary_color, secondary_color, locale, number_format, currency, date_format, time_format FROM company WHERE workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid");
    const companySettings = companyResult.rows[0] || { primary_color: '#2563eb', secondary_color: '#64748b', locale: 'de-DE', number_format: 'european', currency: 'EUR', date_format: 'DD.MM.YYYY', time_format: '24h' };

    const result = await sendInvoiceEmail(recipient, pdfBuffer, storedInvoice, format, text, processedAttachments, companySettings);
    
    res.json({
      success: true,
      message: 'Rechnung erfolgreich per E-Mail versendet',
      messageId: result.messageId,
      copyRecipient: result.copyRecipient,
      copyAccepted: result.copyAccepted,
      ...(result.warning ? { warning: result.warning } : {})
    });
    
  } catch (error) {
    if (guardFailure(res, error)) return;
    logger.error('Fehler beim E-Mail-Versand:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Fehler beim E-Mail-Versand',
      error: error.message 
    });
  }
});

// Send reminder email
router.post('/send-reminder', requireCompanyReadiness, async (req, res) => {
  try {
    const { customerEmails, reminderPDF, invoiceData, stage, fee, claim, customText, additionalAttachments } = req.body;
    
    if (!customerEmails || !Array.isArray(customerEmails) || customerEmails.length === 0 || !reminderPDF || !invoiceData || !stage) {
      return res.status(400).json({ 
        success: false, 
        message: 'Fehlende Parameter: customerEmails (Array), reminderPDF, invoiceData und stage sind erforderlich' 
      });
    }

    const recipients = normaliseRecipients(customerEmails);
    const stageNumber = Number(stage);
    if (!Number.isInteger(stageNumber) || stageNumber < 1 || stageNumber > 3) throw new MailGuardError('Unbekannte Mahnstufe.');
    const feeNumber = Number(fee || 0);
    if (!Number.isFinite(feeNumber) || feeNumber < 0 || feeNumber > 10000) throw new MailGuardError('Die Mahngebühr ist ungültig.');
    const storedInvoice = await invoiceMailData(query, invoiceData);
    const text = safeCustomText(customText);
    const reminderBuffer = checkDocumentContent(decodeBase64(reminderPDF, 'Die Mahnung'));
    const processedAttachments = safeAttachments(additionalAttachments);
    takeWorkspaceMailQuota(currentWorkspaceId(req), recipients.length);

    const companyResult = await query("SELECT primary_color, secondary_color, locale, number_format, currency, date_format, time_format FROM company WHERE workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid");
    const companySettings = companyResult.rows[0] || { primary_color: '#2563eb', secondary_color: '#64748b', locale: 'de-DE', number_format: 'european', currency: 'EUR', date_format: 'DD.MM.YYYY', time_format: '24h' };

    const result = await sendReminderEmail(
      recipients,
      reminderBuffer.toString('base64'),
      storedInvoice,
      stageNumber,
      feeNumber,
      text,
      companySettings,
      processedAttachments,
      claim
    );
    
    res.json(result);
    
  } catch (error) {
    if (guardFailure(res, error)) return;
    logger.error('Fehler beim Mahnungs-Versand:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Fehler beim Mahnungs-Versand',
      error: error.message 
    });
  }
});

export default router;

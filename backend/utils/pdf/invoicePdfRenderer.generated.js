// @generated – nicht von Hand ändern.
// Quelle: src/utils/pdf/serverInvoicePdf.ts, erzeugt mit `node scripts/build-server-pdf.mjs`.
// Quellen-Prüfsumme: 32199ead9050f11780b17cb82c3d9aa7a7c2f097884a0ba5323bcd899a934080
/* eslint-disable */
import { jsPDF } from "jspdf";
import { calculateDocumentMoney } from "../documentMoney.js";
import { invoiceVatTreatmentInfo, resolveInvoiceVatTreatment } from "../../shared/vat/treatment.js";
//#region src/utils/formatters.ts
function getNumberLocale(locale = "de-DE", numberFormat) {
	if (numberFormat === "american") return "en-US";
	if (numberFormat === "european") return "de-DE";
	return locale;
}
function formatCurrency(amount, locale = "de-DE", numberFormat, currency) {
	if (!Number.isFinite(amount)) return "";
	try {
		return new Intl.NumberFormat(getNumberLocale(locale, numberFormat), {
			style: "currency",
			currency: currency?.toUpperCase() || getCurrencyForLocale(locale),
			minimumFractionDigits: 2,
			maximumFractionDigits: 2
		}).format(amount);
	} catch {
		return new Intl.NumberFormat(getNumberLocale(locale, numberFormat), {
			style: "currency",
			currency: "EUR",
			minimumFractionDigits: 2,
			maximumFractionDigits: 2
		}).format(amount);
	}
}
function formatDate(value, locale = "de-DE", dateFormat) {
	if (value === null || value === void 0) return "";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	if (!dateFormat) return date.toLocaleDateString(locale);
	const day = String(date.getDate()).padStart(2, "0");
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const year = String(date.getFullYear());
	switch (dateFormat) {
		case "DD/MM/YYYY": return `${day}/${month}/${year}`;
		case "MM/DD/YYYY": return `${month}/${day}/${year}`;
		case "YYYY-MM-DD": return `${year}-${month}-${day}`;
		default: return `${day}.${month}.${year}`;
	}
}
function getCurrencyForLocale(locale) {
	switch (locale) {
		case "de-DE": return "EUR";
		case "en-US": return "USD";
		case "fr-FR": return "EUR";
		case "es-ES": return "EUR";
		default: return "EUR";
	}
}
//#endregion
//#region src/utils/pdf/taxCalculations.ts
/**
* Calculate tax breakdown by rate for invoice items
* @param items - Invoice items
* @param invoice - Optional invoice object for global discount
* @returns Tax breakdown by rate
*/
function calculateTaxBreakdown(items, invoice) {
	const result = calculateDocumentMoney({
		items,
		globalDiscountType: invoice?.globalDiscountType,
		globalDiscountValue: invoice?.globalDiscountValue,
		globalDiscountAmount: invoice?.globalDiscountAmount,
		agreedTotal: invoice?.agreedTotal
	}, { documentType: invoice?.documentType === "credit_note" ? "credit_note" : "invoice" });
	if (invoice?.id && (Number.isFinite(invoice.taxAmount) && Math.abs(result.taxAmount - Number(invoice.taxAmount)) > .005 || Number.isFinite(invoice.total) && Math.abs(result.total - Number(invoice.total)) > .005)) throw new Error("Die gespeicherten Dokumentbeträge stimmen nicht mit Positionen und Rabatten überein. Bitte prüfen Sie die Rechnung bzw. das Angebot. Ein Entwurf kann durch erneutes Speichern neu berechnet werden.");
	return result.taxBreakdown;
}
/**
* Check if any discounts exist in invoice items
* @param items - Invoice items
* @returns Whether discounts exist
*/
function checkHasDiscounts(items) {
	return items.some((item) => item.discountAmount && item.discountAmount > 0 || item.discountValue && item.discountValue > 0);
}
/**
* Check if invoice has only 0% tax rate
* @param items - Invoice items
* @returns Whether only 0% tax rate is used
*/
function hasOnlyZeroTaxRate(items) {
	return items.length > 0 && items.every((item) => item.taxRate === 0);
}
//#endregion
//#region src/utils/pdf/colorUtils.ts
/**
* Converts hex color to RGB values
* @param hex - Hex color string (with or without #)
* @returns RGB color object
*/
function hexToRgb(hex) {
	if (!hex || typeof hex !== "string") return {
		r: 37,
		g: 99,
		b: 235
	};
	const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
	return result ? {
		r: parseInt(result[1], 16),
		g: parseInt(result[2], 16),
		b: parseInt(result[3], 16)
	} : {
		r: 37,
		g: 99,
		b: 235
	};
}
//#endregion
//#region src/utils/pdf/imageHelpers.ts
/**
* Image helper utilities for PDF generation
*/
/**
* Load an image from a URL or data URL
* @param src - Image source (URL or data URL)
* @returns Promise that resolves with the loaded image
*/
function loadImage(src) {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = (err) => reject(err);
		if (!src.startsWith("data:") && !src.startsWith("blob:")) img.crossOrigin = "anonymous";
		if (src.startsWith("data:")) img.src = src;
		else if (src.startsWith("blob:")) img.src = src;
		else img.src = src;
	});
}
/**
* Browser und jsPDF unterstützen unterschiedliche Bildformate. Beide
* Zeichenflächen erhalten deshalb dasselbe, vom Browser dekodierte PNG.
* So funktionieren auch SVG-, WebP- und GIF-Logos im exportierten Dokument.
*/
async function loadPdfImage(source) {
	const image = await loadImage(source);
	const width = image.naturalWidth || image.width;
	const height = image.naturalHeight || image.height;
	if (!(width > 0 && height > 0)) throw new Error("Das Logo hat keine gültigen Bildmaße.");
	const scale = Math.min(1, 2048 / Math.max(width, height));
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(width * scale));
	canvas.height = Math.max(1, Math.round(height * scale));
	const context = canvas.getContext("2d");
	if (!context) throw new Error("Das Logo konnte nicht für das PDF aufbereitet werden.");
	context.drawImage(image, 0, 0, canvas.width, canvas.height);
	const normalized = canvas.toDataURL("image/png");
	if (!normalized.startsWith("data:image/png;base64,")) throw new Error("Das Logo konnte nicht als PNG gelesen werden.");
	return {
		source: normalized,
		format: "PNG",
		width,
		height
	};
}
//#endregion
//#region \0server-pdf-logger
const write = (level) => (message, meta) => console[level]("[pdf]", message, meta ?? "");
var _server_pdf_logger_default = {
	error: write("error"),
	warn: write("warn"),
	info: write("info"),
	debug: () => {}
};
//#endregion
//#region src/utils/paymentInformation.ts
/**
* Resolve the payment details used in documents. In company mode the account
* holder follows the current company name; bank details remain editable.
*/
function getEffectivePaymentInformation(company) {
	const configured = company.paymentInformation || {};
	const isCompanyMode = company.paymentInformationMode === "company";
	return {
		...configured,
		accountHolder: isCompanyMode ? company.name : configured.accountHolder || company.name,
		bankAccount: isCompanyMode ? company.bankAccount || configured.bankAccount : configured.bankAccount || company.bankAccount,
		bic: isCompanyMode ? company.bic || configured.bic : configured.bic || company.bic
	};
}
//#endregion
//#region src/utils/pdf/documentRenderer.ts
const designs = {
	classic: {
		titleInHeader: false,
		tableHeader: "light",
		zebra: false,
		rowLines: true,
		grandTotal: "rule",
		heading: "dark",
		footer: "columns"
	},
	modern: {
		titleInHeader: true,
		tableHeader: "accent",
		zebra: true,
		rowLines: false,
		grandTotal: "box",
		heading: "accent",
		footer: "columnsHeadings"
	},
	minimal: {
		titleInHeader: false,
		tableHeader: "rule",
		zebra: false,
		rowLines: true,
		grandTotal: "ruleLarge",
		heading: "label",
		footer: "columns"
	},
	elegant: {
		titleInHeader: false,
		tableHeader: "accentRule",
		zebra: false,
		rowLines: false,
		grandTotal: "double",
		heading: "accent",
		footer: "centered"
	},
	bold: {
		titleInHeader: true,
		tableHeader: "dark",
		zebra: false,
		rowLines: true,
		grandTotal: "accentRule",
		heading: "dark",
		footer: "columnsHeadings"
	}
};
const PAGE_WIDTH = 210;
const PAGE_HEIGHT = 297;
const LEFT = 20;
const RIGHT = 190;
const CONTENT_WIDTH = 170;
const META_LEFT = 125;
const SENDER_Y = 57;
const RECIPIENT_Y = 63.5;
const FOOTER_TOP = 271;
const PT = .3528;
const INK = {
	r: 17,
	g: 24,
	b: 39
};
const TEXT = {
	r: 31,
	g: 41,
	b: 55
};
const MUTED = {
	r: 107,
	g: 114,
	b: 128
};
const LINE = {
	r: 229,
	g: 231,
	b: 235
};
const LINE_STRONG = {
	r: 209,
	g: 213,
	b: 219
};
const FILL = {
	r: 243,
	g: 244,
	b: 246
};
const WHITE = {
	r: 255,
	g: 255,
	b: 255
};
const NEGATIVE = {
	r: 185,
	g: 28,
	b: 28
};
const POSITIVE = {
	r: 21,
	g: 128,
	b: 61
};
function mix(color, target, amount) {
	return {
		r: Math.round(color.r + (target.r - color.r) * amount),
		g: Math.round(color.g + (target.g - color.g) * amount),
		b: Math.round(color.b + (target.b - color.b) * amount)
	};
}
/** Text auf farbiger Fläche: dunkel auf hellen, weiß auf kräftigen Farben. */
function readableOn(color) {
	return (.299 * color.r + .587 * color.g + .114 * color.b) / 255 > .62 ? INK : WHITE;
}
function lineHeight(fontSize, factor = 1.4) {
	return fontSize * PT * factor;
}
var DocumentWriter = class {
	pdf;
	model;
	settings;
	company;
	options;
	config;
	accent;
	footerLayout;
	footerTop;
	bottomLimit;
	y = 0;
	pageCount = 1;
	constructor(pdf, model, settings, company, options = {}) {
		this.pdf = pdf;
		this.model = model;
		this.settings = settings;
		this.company = company;
		this.options = options;
		this.config = designs[settings.design] || designs.classic;
		this.accent = hexToRgb(settings.accentColor);
		this.footerLayout = this.layoutFooter();
		this.footerTop = this.footerLayout ? Math.min(FOOTER_TOP, 287 - this.footerLayout.height) : 285;
		this.bottomLimit = this.footerLayout ? this.footerTop - 6 : 279;
	}
	font(style, size) {
		this.pdf.setFont(this.settings.font, style);
		this.pdf.setFontSize(size);
	}
	color(value) {
		this.pdf.setTextColor(value.r, value.g, value.b);
	}
	fill(value) {
		this.pdf.setFillColor(value.r, value.g, value.b);
	}
	stroke(value, width) {
		this.pdf.setDrawColor(value.r, value.g, value.b);
		this.pdf.setLineWidth(width);
	}
	wrap(text, width) {
		const lines = this.pdf.splitTextToSize(text, Math.max(width, 4));
		return lines.length > 0 ? lines : [""];
	}
	/** Verkleinert die Schrift, bis der Text in die Breite passt. */
	fitSize(text, style, size, maxWidth, minSize) {
		let current = size;
		this.font(style, current);
		while (current > minSize && this.pdf.getTextWidth(text) > maxWidth) {
			current -= 1;
			this.font(style, current);
		}
		return current;
	}
	/**
	* Firmenname ohne Logo: erst verkleinern, dann höchstens zweizeilig
	* umbrechen, damit lange Namen weder abgeschnitten noch überlagert werden.
	*/
	brandName(x, baseline, align, style, size, minSize, maxWidth, color) {
		const name = this.company.name || "";
		const fitted = this.fitSize(name, style, size, maxWidth, minSize);
		this.font(style, fitted);
		this.color(color);
		const lines = this.wrap(name, maxWidth).slice(0, 2);
		const step = lineHeight(fitted, 1.2);
		const start = baseline - (lines.length - 1) * step / 2;
		lines.forEach((line, index) => {
			this.pdf.text(line, x, start + index * step, align === "left" ? void 0 : { align });
		});
	}
	displayTitle() {
		return this.settings.design === "modern" || this.settings.design === "elegant" ? this.model.title.toLocaleUpperCase("de-DE") : this.model.title;
	}
	ensure(height) {
		if (this.y + height <= this.bottomLimit) return false;
		this.newPage();
		return true;
	}
	newPage() {
		this.pdf.addPage();
		this.pageCount += 1;
		this.decoratePage();
		this.font("normal", 8);
		this.color(MUTED);
		const label = [this.model.title, this.model.number].filter(Boolean).join(" ");
		this.pdf.text(label, RIGHT, 16, { align: "right" });
		const nameWidth = CONTENT_WIDTH - this.pdf.getTextWidth(label) - 8;
		this.pdf.text(this.wrap(this.company.name || "", nameWidth)[0], LEFT, 16);
		this.stroke(LINE, .2);
		this.pdf.line(LEFT, 19.5, RIGHT, 19.5);
		this.y = 29;
	}
	/** Flächen, die auf jeder Seite stehen. */
	decoratePage() {
		if (this.settings.design === "modern") {
			this.fill(this.accent);
			this.pdf.rect(0, 0, PAGE_WIDTH, 5, "F");
		} else if (this.settings.design === "bold") {
			this.fill(this.accent);
			this.pdf.rect(0, 0, 7, PAGE_HEIGHT, "F");
		}
	}
	async brand(x, y, maxWidth, maxHeight, align, fallback) {
		const logo = this.company.logo;
		if (logo && this.settings.showLogo) {
			let timeout;
			try {
				const image = await Promise.race([(this.options.loadImage || loadPdfImage)(logo), new Promise((_, reject) => {
					timeout = setTimeout(() => reject(/* @__PURE__ */ new Error("Logo loading timeout")), 5e3);
				})]);
				const ratio = image.width / image.height;
				const width = ratio > maxWidth / maxHeight ? maxWidth : maxHeight * ratio;
				const height = width / ratio;
				const startX = align === "center" ? x - width / 2 : align === "right" ? x - width : x;
				this.pdf.addImage(image.source, image.format, startX, y + (maxHeight - height) / 2, width, height, void 0, "FAST");
				return;
			} catch (error) {
				if (this.options.strictImages) throw error;
				_server_pdf_logger_default.warn("Logo konnte nicht geladen werden:", { error: String(error) });
			} finally {
				if (timeout !== void 0) clearTimeout(timeout);
			}
		}
		fallback();
	}
	async letterhead() {
		const { company } = this;
		switch (this.settings.design) {
			case "modern": {
				await this.brand(LEFT, 13, 70, 20, "left", () => this.brandName(LEFT, 24, "left", "bold", 15, 10, 80, INK));
				const title = this.displayTitle();
				const size = this.fitSize(title, "bold", 22, 92, 13);
				this.font("bold", size);
				this.color(this.accent);
				this.pdf.text(title, RIGHT, 25, { align: "right" });
				if (this.model.number) {
					this.font("normal", 10);
					this.color(MUTED);
					this.pdf.text(this.model.number, RIGHT, 31.5, { align: "right" });
				}
				break;
			}
			case "minimal": {
				await this.brand(LEFT, 14, 55, 15, "left", () => this.brandName(LEFT, 22, "left", "bold", 12, 9, 95, INK));
				const contact = [
					company.address,
					[company.postalCode, company.city].filter(Boolean).join(" "),
					company.phone,
					company.email,
					company.website
				].filter((line) => Boolean(line && line.trim()));
				this.font("normal", 7.5);
				this.color(MUTED);
				contact.slice(0, 5).forEach((line, index) => {
					this.pdf.text(this.wrap(line, 60)[0], RIGHT, 16 + index * 3.6, { align: "right" });
				});
				break;
			}
			case "elegant": {
				await this.brand(PAGE_WIDTH / 2, 11, 70, 20, "center", () => this.brandName(PAGE_WIDTH / 2, 23, "center", "normal", 20, 12, 150, this.accent));
				const address = [company.address, [company.postalCode, company.city].filter(Boolean).join(" ")].filter(Boolean).join("  ·  ");
				if (address) {
					this.font("normal", 7.5);
					this.color(MUTED);
					this.pdf.text(this.wrap(address, 150)[0], PAGE_WIDTH / 2, 35.5, { align: "center" });
				}
				this.stroke(this.accent, .4);
				this.pdf.line(LEFT, 39.5, RIGHT, 39.5);
				this.stroke(this.accent, .15);
				this.pdf.line(LEFT, 40.6, RIGHT, 40.6);
				break;
			}
			case "bold": {
				const title = this.model.title;
				const size = this.fitSize(title, "bold", 28, 100, 16);
				this.font("bold", size);
				this.color(INK);
				this.pdf.text(title, LEFT, 29);
				if (this.model.number) {
					this.font("bold", 11);
					this.color(this.accent);
					this.pdf.text(this.model.number, LEFT, 36.5);
				}
				await this.brand(RIGHT, 13, 60, 22, "right", () => this.brandName(RIGHT, 24, "right", "bold", 13, 9, 70, INK));
				break;
			}
			default: await this.brand(RIGHT, 12, 70, 22, "right", () => this.brandName(RIGHT, 24, "right", "bold", 16, 10, 100, this.accent));
		}
	}
	/** Absenderzeile und Anschrift im Sichtfenster; liefert das Ende des Blocks. */
	recipient() {
		const { company, model } = this;
		const addressPart = [company.address, [company.postalCode, company.city].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
		let name = company.name || "";
		let senderSize = 7;
		const senderText = () => [name, addressPart].filter(Boolean).join(" · ");
		this.font("normal", senderSize);
		while (senderSize > 5.5 && this.pdf.getTextWidth(senderText()) > 85) {
			senderSize -= .5;
			this.font("normal", senderSize);
		}
		while (name.length > 8 && this.pdf.getTextWidth(senderText()) > 85) name = `${name.slice(0, -2).trimEnd()}…`;
		const senderLine = this.wrap(senderText(), 85)[0];
		this.color(MUTED);
		this.pdf.text(senderLine, LEFT, SENDER_Y);
		this.stroke(LINE_STRONG, .2);
		this.pdf.line(LEFT, 58.3, LEFT + Math.min(this.pdf.getTextWidth(senderLine), 85), 58.3);
		const customer = model.recipient;
		const lines = [
			customer.name,
			customer.addressSupplement,
			customer.address,
			[customer.postalCode, customer.city].filter(Boolean).join(" "),
			customer.country && customer.country !== "Deutschland" ? customer.country : ""
		].filter((line) => Boolean(line && line.trim()));
		this.font("normal", 10);
		this.color(INK);
		let y = RECIPIENT_Y;
		for (const line of lines) for (const part of this.wrap(line, 85).slice(0, 2)) {
			this.pdf.text(part, LEFT, y);
			y += 4.6;
		}
		return y;
	}
	/** Informationsblock rechts neben dem Sichtfenster. */
	meta() {
		const width = 65;
		let y = SENDER_Y;
		this.model.meta.forEach((field, index) => {
			this.font("normal", 8.5);
			const labelWidth = this.pdf.getTextWidth(field.label);
			this.color(MUTED);
			this.pdf.text(field.label, META_LEFT, y);
			this.font(index === 0 ? "bold" : "normal", 8.5);
			this.color(INK);
			const valueLines = this.wrap(field.value || "–", Math.max(width - labelWidth - 4, 22));
			valueLines.forEach((line, lineIndex) => {
				this.pdf.text(line, RIGHT, y + lineIndex * 3.8, { align: "right" });
			});
			y += valueLines.length * 3.8 + 1;
		});
		return y;
	}
	title() {
		const title = this.displayTitle();
		const number = this.model.number || "";
		switch (this.settings.design) {
			case "minimal": {
				const size = this.fitSize(title, "normal", 24, CONTENT_WIDTH, 16);
				this.font("normal", size);
				this.color(INK);
				this.pdf.text(title, LEFT, this.y + 7);
				this.y += 7;
				if (number) {
					this.font("normal", 10);
					this.color(this.accent);
					this.pdf.text(number, LEFT, this.y + 6);
					this.y += 6;
				}
				this.y += 9;
				break;
			}
			case "elegant":
				this.font("normal", 15);
				this.color(this.accent);
				this.pdf.text(title, LEFT, this.y + 5, { charSpace: .8 });
				this.y += 5;
				if (number) {
					this.font("normal", 9.5);
					this.color(MUTED);
					this.pdf.text(number, LEFT, this.y + 5.5);
					this.y += 5.5;
				}
				this.y += 9;
				break;
			default: {
				const size = this.fitSize(title, "bold", 16, 110, 12);
				this.font("bold", size);
				this.color(INK);
				this.pdf.text(title, LEFT, this.y + 5);
				if (number) {
					const titleWidth = this.pdf.getTextWidth(title);
					this.font("normal", 11);
					this.color(MUTED);
					const numberX = LEFT + titleWidth + 3;
					if (numberX + this.pdf.getTextWidth(number) <= RIGHT) this.pdf.text(number, numberX, this.y + 5);
					else {
						this.pdf.text(number, LEFT, this.y + 10.5);
						this.y += 5.5;
					}
				}
				this.y += 13;
				break;
			}
		}
	}
	heading(text) {
		const { heading } = this.config;
		this.ensure(10);
		if (heading === "label") {
			this.font("bold", 7.5);
			this.color(MUTED);
			this.pdf.text(text.toLocaleUpperCase("de-DE"), LEFT, this.y, { charSpace: .3 });
		} else {
			this.font("bold", 9.5);
			this.color(heading === "accent" ? this.accent : INK);
			this.pdf.text(text, LEFT, this.y);
		}
		this.y += 5;
	}
	paragraph(text, options = {}) {
		const size = options.size ?? 9.5;
		const step = lineHeight(size, 1.45);
		this.font(options.style ?? "normal", size);
		const lines = text.split("\n").flatMap((line) => this.wrap(line, options.width ?? CONTENT_WIDTH));
		for (const line of lines) {
			if (this.ensure(step)) this.font(options.style ?? "normal", size);
			this.color(options.color ?? TEXT);
			this.pdf.text(line, options.x ?? LEFT, this.y);
			this.y += step;
		}
	}
	notice(notice) {
		this.font("normal", 8);
		const lines = this.wrap(notice.text, 162);
		const height = 11 + lines.length * 3.7;
		this.ensure(height + 4);
		this.fill(FILL);
		this.stroke(LINE_STRONG, .3);
		this.pdf.rect(LEFT, this.y - 4, CONTENT_WIDTH, height, "FD");
		this.font("bold", 9);
		this.color(INK);
		this.pdf.text(notice.title, 24, this.y + 1.5);
		this.font("normal", 8);
		this.color(MUTED);
		this.pdf.text(lines, 24, this.y + 6.5);
		this.y += height + 4;
	}
	tableHeader(columns) {
		const style = this.config.tableHeader;
		const height = 8;
		const top = this.y;
		let textColor = INK;
		if (style === "light") {
			this.fill(FILL);
			this.pdf.rect(LEFT, top, CONTENT_WIDTH, height, "F");
		} else if (style === "accent") {
			this.fill(this.accent);
			this.pdf.rect(LEFT, top, CONTENT_WIDTH, height, "F");
			textColor = readableOn(this.accent);
		} else if (style === "dark") {
			this.fill(INK);
			this.pdf.rect(LEFT, top, CONTENT_WIDTH, height, "F");
			textColor = WHITE;
		} else if (style === "accentRule") {
			this.stroke(this.accent, .5);
			this.pdf.line(LEFT, top, RIGHT, top);
			this.stroke(this.accent, .25);
			this.pdf.line(LEFT, top + height, RIGHT, top + height);
			textColor = this.accent;
		} else {
			this.stroke(INK, .3);
			this.pdf.line(LEFT, top + height, RIGHT, top + height);
			textColor = MUTED;
		}
		const uppercase = style === "rule";
		this.font("bold", uppercase ? 7 : 8);
		this.color(textColor);
		for (const column of columns) {
			const label = uppercase ? column.label.toLocaleUpperCase("de-DE") : column.label;
			const text = this.wrap(label, column.width - 3)[0];
			if (column.align === "right") this.pdf.text(text, column.x + column.width - 2, top + 5.3, { align: "right" });
			else this.pdf.text(text, column.x + 2, top + 5.3);
		}
		this.y = top + height;
	}
	table(table) {
		const fixed = table.columns.reduce((sum, column) => sum + (column.width ?? 0), 0);
		const flexible = Math.max(CONTENT_WIDTH - fixed, 30);
		let x = LEFT;
		const columns = table.columns.map((column) => {
			const width = column.width ?? flexible;
			const positioned = {
				...column,
				x,
				width
			};
			x += width;
			return positioned;
		});
		const fontSize = 9;
		const step = lineHeight(fontSize, 1.35);
		const fullPageRowHeight = this.bottomLimit - 29 - 8;
		this.font("normal", fontSize);
		const firstRowHeight = (table.rows[0] ? Math.max(...columns.map((column, index) => this.wrap(table.rows[0][index] ?? "", column.width - 4).length)) : 0) * step + 3.4;
		this.ensure(8 + (firstRowHeight <= fullPageRowHeight ? firstRowHeight : 12));
		this.tableHeader(columns);
		const zebraFill = mix(this.accent, WHITE, .93);
		table.rows.forEach((row, rowIndex) => {
			this.font("normal", fontSize);
			const cells = columns.map((column, index) => this.wrap(row[index] ?? "", column.width - 4));
			const lines = Math.max(...cells.map((cell) => cell.length));
			const rowHeight = lines * step + 3.4;
			if (rowHeight <= fullPageRowHeight && this.ensure(rowHeight)) this.tableHeader(columns);
			let offset = 0;
			while (offset < lines) {
				if (this.ensure(step + 3.4)) this.tableHeader(columns);
				const capacity = Math.max(1, Math.floor((this.bottomLimit - this.y - 3.4) / step));
				const count = Math.min(lines - offset, capacity);
				const height = count * step + 3.4;
				const top = this.y;
				if (this.config.zebra && rowIndex % 2 === 1) {
					this.fill(zebraFill);
					this.pdf.rect(LEFT, top, CONTENT_WIDTH, height, "F");
				}
				this.font("normal", fontSize);
				this.color(TEXT);
				cells.forEach((cellLines, index) => {
					const column = columns[index];
					cellLines.slice(offset, offset + count).forEach((line, lineIndex) => {
						const baseline = top + 1.7 + step * .78 + lineIndex * step;
						if (column.align === "right") this.pdf.text(line, column.x + column.width - 2, baseline, { align: "right" });
						else this.pdf.text(line, column.x + 2, baseline);
					});
				});
				if (this.config.rowLines) {
					this.stroke(LINE, .2);
					this.pdf.line(LEFT, top + height, RIGHT, top + height);
				}
				this.y = top + height;
				offset += count;
			}
		});
		if (this.config.tableHeader === "accentRule") {
			this.stroke(this.accent, .25);
			this.pdf.line(LEFT, this.y, RIGHT, this.y);
		} else if (!this.config.rowLines) {
			this.stroke(LINE_STRONG, .2);
			this.pdf.line(LEFT, this.y, RIGHT, this.y);
		}
		this.y += 7;
	}
	totals(totals) {
		const left = 100;
		const labelX = 102;
		const valueX = 188;
		const step = 5.2;
		const style = this.config.grandTotal;
		const grandHeight = style === "box" ? 14 : style === "accentRule" ? 12 : 11;
		this.ensure(totals.lines.length * step + grandHeight + 4);
		for (const line of totals.lines) {
			this.font("normal", 9);
			const valueWidth = this.pdf.getTextWidth(line.value);
			this.color(MUTED);
			this.pdf.text(this.wrap(line.label, 86 - valueWidth - 4)[0], labelX, this.y);
			this.color(line.tone === "negative" ? NEGATIVE : line.tone === "positive" ? POSITIVE : TEXT);
			this.pdf.text(line.value, valueX, this.y, { align: "right" });
			this.y += step;
		}
		const grand = totals.grand;
		const size = style === "accentRule" ? 12.5 : style === "ruleLarge" ? 13 : style === "box" ? 10.5 : 11;
		this.font("bold", size);
		const fitted = this.fitSize(`${grand.label}  ${grand.value}`, "bold", size, 86 - (style === "box" ? 2 : 0), 8);
		const labelStyle = style === "ruleLarge" ? "normal" : "bold";
		const labelSize = style === "ruleLarge" ? Math.min(9.5, fitted) : fitted;
		const drawGrand = (labelColor, valueColor, inset = 0) => {
			this.font(labelStyle, labelSize);
			this.color(labelColor);
			this.pdf.text(grand.label, labelX + inset, this.y);
			this.font("bold", fitted);
			this.color(valueColor);
			this.pdf.text(grand.value, valueX - inset, this.y, { align: "right" });
		};
		switch (style) {
			case "box": {
				const top = this.y - 2;
				this.fill(this.accent);
				this.pdf.rect(left, top, 90, 10, "F");
				const textColor = readableOn(this.accent);
				this.y = top + 6.6;
				drawGrand(textColor, textColor, 1);
				this.y = top + 14;
				break;
			}
			case "accentRule":
				this.stroke(this.accent, 1);
				this.pdf.line(left, this.y - 1.5, RIGHT, this.y - 1.5);
				this.y += 5;
				drawGrand(INK, this.accent);
				this.y += 5;
				break;
			case "double":
				this.stroke(this.accent, .3);
				this.pdf.line(left, this.y - 1.5, RIGHT, this.y - 1.5);
				this.y += 4.5;
				drawGrand(this.accent, this.accent);
				this.y += 2.8;
				this.stroke(this.accent, .25);
				this.pdf.line(left, this.y, RIGHT, this.y);
				this.pdf.line(left, this.y + .9, RIGHT, this.y + .9);
				this.y += 5;
				break;
			case "ruleLarge":
				this.stroke(INK, .3);
				this.pdf.line(left, this.y - 1.5, RIGHT, this.y - 1.5);
				this.y += 5.5;
				drawGrand(MUTED, INK);
				this.y += 5;
				break;
			default:
				this.stroke(INK, .35);
				this.pdf.line(left, this.y - 1.5, RIGHT, this.y - 1.5);
				this.y += 4.5;
				drawGrand(INK, this.accent);
				this.y += 5;
		}
	}
	payment(payment) {
		const step = 4.3;
		this.font("normal", 9);
		const fields = payment.fields.map((field, index) => {
			this.font("normal", 9);
			const label = this.wrap(field.label, 32);
			this.font(index === payment.fields.length - 1 ? "bold" : "normal", 9);
			const value = this.wrap(field.value, 136);
			return {
				label,
				value,
				lines: Math.max(label.length, value.length)
			};
		});
		const paragraphHeight = (text, style) => {
			if (!text) return 0;
			this.font(style, 9);
			return text.split("\n").reduce((sum, line) => sum + this.wrap(line, CONTENT_WIDTH).length, 0) * lineHeight(9, 1.45);
		};
		const height = 5 + paragraphHeight(payment.emphasis, "bold") + paragraphHeight(payment.intro, "normal") + fields.reduce((sum, field) => sum + field.lines * step, 0);
		this.ensure(height <= this.bottomLimit - 29 ? height : 10);
		this.heading(payment.heading);
		if (payment.emphasis) this.paragraph(payment.emphasis, {
			size: 9,
			color: this.accent,
			style: "bold"
		});
		if (payment.intro) this.paragraph(payment.intro, {
			size: 9,
			color: MUTED
		});
		fields.forEach((field, index) => {
			for (let lineIndex = 0; lineIndex < field.lines; lineIndex += 1) {
				this.ensure(step);
				this.font("normal", 9);
				this.color(MUTED);
				if (field.label[lineIndex]) this.pdf.text(field.label[lineIndex], LEFT, this.y);
				this.font(index === fields.length - 1 ? "bold" : "normal", 9);
				this.color(INK);
				if (field.value[lineIndex]) this.pdf.text(field.value[lineIndex], 54, this.y);
				this.y += step;
			}
		});
	}
	signature(signature) {
		this.font("normal", 9);
		const height = 5 + signature.lines.reduce((sum, text) => sum + text.split("\n").reduce((count, line) => count + this.wrap(line, CONTENT_WIDTH).length, 0), 0) * lineHeight(9, 1.45) + (signature.image ? 30 : 0);
		this.ensure(height <= this.bottomLimit - 29 ? height : 10);
		this.heading(signature.heading);
		for (const line of signature.lines) this.paragraph(line, {
			size: 9,
			color: MUTED
		});
		if (!signature.image) return;
		this.ensure(30);
		this.y += 1;
		try {
			this.pdf.addImage(signature.image, "PNG", LEFT, this.y, 80, 25, void 0, "FAST");
			this.stroke(LINE_STRONG, .3);
			this.pdf.rect(LEFT, this.y, 80, 25);
			this.y += 29;
		} catch (error) {
			if (this.options.strictImages) throw error;
			_server_pdf_logger_default.warn("Could not add signature image to PDF:", { error });
			this.paragraph("[Unterschrift vorhanden, konnte nicht geladen werden]", {
				size: 9,
				color: MUTED
			});
		}
	}
	footerColumns() {
		const { company } = this;
		const payment = getEffectivePaymentInformation(company);
		return [
			{
				heading: "Anschrift",
				lines: [
					company.name,
					company.address,
					[company.postalCode, company.city].filter(Boolean).join(" ")
				]
			},
			{
				heading: "Kontakt",
				lines: [
					company.phone ? `Tel. ${company.phone}` : "",
					company.email,
					company.website || ""
				]
			},
			{
				heading: "Steuern",
				lines: [company.taxIdentificationNumber ? `Steuernr. ${company.taxIdentificationNumber}` : "", company.taxId ? `USt-IdNr. ${company.taxId}` : ""]
			},
			{
				heading: "Bankverbindung",
				lines: this.settings.showBankDetails && payment.bankAccount ? [
					payment.bankName || "",
					`IBAN ${payment.bankAccount}`,
					payment.bic ? `BIC ${payment.bic}` : ""
				] : []
			}
		].map((column) => ({
			...column,
			lines: column.lines.filter((line) => Boolean(line && line.trim()))
		})).filter((column) => column.lines.length > 0);
	}
	/**
	* Misst den Fuß vorab: Schriftgröße und Spaltenbreiten richten sich nach dem
	* längsten Eintrag, damit IBAN, E-Mail und Steuernummern nicht mitten im
	* Wort umbrechen. Die Höhe bestimmt, wo der Inhalt jeder Seite endet.
	*/
	layoutFooter() {
		if (!this.settings.showFooter) return null;
		const columns = this.footerColumns();
		if (columns.length === 0) return null;
		const withHeadings = this.config.footer === "columnsHeadings";
		const centered = this.config.footer === "centered";
		const gap = 4;
		for (const size of [
			7,
			6.5,
			6
		]) {
			this.font("normal", size);
			if (centered) {
				const lines = columns.map((column) => column.lines.join("  ·  "));
				if (size > 6 && lines.some((line) => this.pdf.getTextWidth(line) > CONTENT_WIDTH)) continue;
				const wrapped = lines.flatMap((line) => this.wrap(line, CONTENT_WIDTH));
				return {
					size,
					columns: [{
						heading: "",
						lines: wrapped,
						x: PAGE_WIDTH / 2,
						width: CONTENT_WIDTH
					}],
					height: 4.5 + wrapped.length * 3.4,
					withHeadings: false,
					centered
				};
			}
			const natural = columns.map((column) => Math.max(...column.lines.map((line) => this.pdf.getTextWidth(line))) + gap);
			const naturalSum = natural.reduce((sum, width) => sum + width, 0);
			if (naturalSum > CONTENT_WIDTH && size > 6) continue;
			const othersWidth = naturalSum - natural[0];
			const widths = naturalSum <= CONTENT_WIDTH ? natural.map((width) => width + (CONTENT_WIDTH - naturalSum) / columns.length) : CONTENT_WIDTH - othersWidth >= 32 ? natural.map((width, index) => index === 0 ? CONTENT_WIDTH - othersWidth : width) : columns.map(() => CONTENT_WIDTH / columns.length);
			let x = LEFT;
			const placed = columns.map((column, index) => {
				const width = widths[index];
				const lines = column.lines.flatMap((line) => this.wrap(line, width - gap + 1));
				const entry = {
					heading: column.heading,
					lines,
					x,
					width
				};
				x += width;
				return entry;
			});
			const rows = Math.max(...placed.map((column) => column.lines.length));
			return {
				size,
				columns: placed,
				height: 4.5 + (withHeadings ? 3.6 : 0) + rows * 3.2,
				withHeadings,
				centered
			};
		}
		return null;
	}
	footer(page, layout) {
		const top = this.footerTop;
		if (layout) {
			this.stroke(layout.centered ? this.accent : LINE_STRONG, .2);
			this.pdf.line(LEFT, top, RIGHT, top);
			for (const column of layout.columns) {
				let y = top + 4.5;
				if (layout.withHeadings) {
					this.font("bold", 6.5);
					this.color(this.settings.design === "modern" ? this.accent : INK);
					this.pdf.text(column.heading.toLocaleUpperCase("de-DE"), column.x, y, { charSpace: .2 });
					y += 3.6;
				}
				this.font("normal", layout.size);
				this.color(MUTED);
				for (const line of column.lines) if (layout.centered) {
					this.pdf.text(line, column.x, y, { align: "center" });
					y += 3.4;
				} else {
					this.pdf.text(line, column.x, y);
					y += 3.2;
				}
			}
		}
		if (this.pageCount > 1) {
			this.font("normal", 7);
			this.color(MUTED);
			this.pdf.text(`Seite ${page} von ${this.pageCount}`, RIGHT, 291, { align: "right" });
		}
	}
	async render() {
		const { model } = this;
		this.decoratePage();
		await this.letterhead();
		const recipientEnd = this.recipient();
		const metaEnd = this.meta();
		this.y = Math.max(recipientEnd, metaEnd, 90) + 10;
		if (!this.config.titleInHeader) this.title();
		if (model.notice) this.notice(model.notice);
		if (model.intro?.trim()) {
			this.paragraph(model.intro.trim(), { size: 9.5 });
			this.y += 4;
		}
		for (const block of model.blocks || []) {
			this.heading(block.heading);
			this.paragraph(block.text, { size: 9.5 });
			this.y += 4;
		}
		if (model.table) this.table(model.table);
		if (model.totals) this.totals(model.totals);
		if (model.clauses?.length) {
			this.y += 3;
			for (const clause of model.clauses) this.paragraph(clause, {
				size: 9,
				style: "bold",
				color: INK
			});
		}
		if (model.notes?.text.trim()) {
			this.y += 6;
			this.heading(model.notes.heading);
			this.paragraph(model.notes.text.trim(), {
				size: 9,
				color: MUTED
			});
		}
		if (model.payment) {
			this.y += 6;
			this.payment(model.payment);
		}
		const texts = (model.texts || []).map((text) => text.trim()).filter(Boolean);
		if (texts.length > 0) {
			this.y += 6;
			texts.forEach((text, index) => {
				if (index > 0) this.y += 2.5;
				this.paragraph(text, {
					size: 9,
					color: MUTED
				});
			});
		}
		if (model.signature) {
			this.y += 8;
			this.signature(model.signature);
		}
		for (let page = 1; page <= this.pageCount; page += 1) {
			this.pdf.setPage(page);
			this.footer(page, this.footerLayout);
		}
	}
};
async function renderBusinessDocument(pdf, model, settings, company, options = {}) {
	await new DocumentWriter(pdf, model, settings, company, options).render();
}
const defaultDocumentTextTemplates = [
	{
		id: "document-text-invoice",
		documentType: "invoice",
		name: "Rechnungstexte",
		subject: "Rechnung {invoiceNumber}",
		introText: "Für die von uns erbrachten Leistungen und Lieferungen berechnen wir Ihnen:",
		closingText: "Vielen Dank für Ihr Vertrauen. Für Rückfragen zu dieser Rechnung sind wir gerne für Sie da.",
		paymentTerms: "Bitte überweisen Sie den Rechnungsbetrag bis zum Fälligkeitsdatum unter Angabe der Rechnungsnummer."
	},
	{
		id: "document-text-quote",
		documentType: "quote",
		name: "Angebotstexte",
		subject: "Ihr Angebot {quoteNumber}",
		introText: "Vielen Dank für Ihre Anfrage. Gerne unterbreiten wir Ihnen folgendes Angebot:",
		closingText: "Wir freuen uns auf Ihre Rückmeldung.",
		paymentTerms: "Dieses Angebot ist 30 Tage gültig."
	},
	{
		id: "document-text-order-confirmation",
		documentType: "orderConfirmation",
		name: "Bestätigungstexte",
		subject: "Auftragsbestätigung {jobNumber}",
		introText: "Vielen Dank für Ihren Auftrag. Hiermit bestätigen wir die folgenden Leistungen:",
		closingText: "Vielen Dank für Ihr Vertrauen.",
		paymentTerms: ""
	},
	{
		id: "document-text-reminder",
		documentType: "reminder",
		name: "Mahntexte",
		subject: "Mahnung zu Rechnung {invoiceNumber}",
		reminderTexts: {
			stage1: "Vielleicht ist die Zahlung der unten aufgeführten Rechnung im Alltag untergegangen. Wir bitten Sie, den offenen Betrag zu prüfen und bei Gelegenheit zu begleichen.",
			stage2: "Leider konnten wir trotz unserer Zahlungserinnerung noch keinen Zahlungseingang feststellen. Bitte begleichen Sie den offenen Betrag umgehend.",
			stage3: "Dies ist unsere letzte Mahnung. Sollte der offene Rechnungsbetrag nicht umgehend eingehen, behalten wir uns weitere Schritte vor."
		}
	}
];
function cloneTextTemplate(template) {
	return {
		...template,
		reminderTexts: template.reminderTexts ? { ...template.reminderTexts } : void 0
	};
}
function getDocumentTextTemplateDefaults(type) {
	return cloneTextTemplate(defaultDocumentTextTemplates.find((item) => item.documentType === type) || defaultDocumentTextTemplates[0]);
}
function hasText(value) {
	return Boolean(value?.trim());
}
function legacyLayoutTemplate(company, type) {
	const candidates = (company.documentTemplates || []).filter((template) => template.documentType === type);
	return candidates.find((template) => template.isDefault) || candidates[0];
}
/**
* Returns the one shared text record for a document type. Older workspaces
* only stored texts on PDF layouts or in the reminder settings; those values
* are used as a migration-safe fallback until the shared record is saved.
*/
function resolveDocumentTextTemplate(company, type) {
	const defaults = getDocumentTextTemplateDefaults(type);
	const saved = company.documentTextTemplates?.find((template) => template.documentType === type);
	const legacy = legacyLayoutTemplate(company, type);
	const legacyReminderTexts = type === "reminder" ? {
		...legacy?.reminderTexts,
		...hasText(company.reminderTextStage1) ? { stage1: company.reminderTextStage1 } : {},
		...hasText(company.reminderTextStage2) ? { stage2: company.reminderTextStage2 } : {},
		...hasText(company.reminderTextStage3) ? { stage3: company.reminderTextStage3 } : {}
	} : void 0;
	const reminderTexts = type === "reminder" ? {
		...defaults.reminderTexts,
		...legacyReminderTexts,
		...saved?.reminderTexts
	} : void 0;
	return {
		...defaults,
		...saved,
		id: saved?.id || defaults.id,
		name: saved?.name || defaults.name,
		subject: saved?.subject ?? legacy?.subject ?? defaults.subject,
		introText: saved?.introText ?? legacy?.introText ?? defaults.introText,
		closingText: saved?.closingText ?? legacy?.closingText ?? defaults.closingText,
		paymentTerms: saved?.paymentTerms ?? legacy?.paymentTerms ?? defaults.paymentTerms,
		reminderTexts
	};
}
/**
* Infer the mode for templates created before shared text templates existed.
* Explicit values always win; default layouts use the shared text by default.
*/
function getDocumentTemplateTextMode(company, template) {
	if (template.textMode) return template.textMode;
	if (template.isDefault) return "global";
	const globalText = resolveDocumentTextTemplate(company, template.documentType);
	const hasCustomText = [
		"subject",
		"introText",
		"closingText",
		"paymentTerms"
	].some((field) => {
		const templateValue = template[field]?.trim();
		const globalValue = globalText[field]?.trim();
		return hasText(templateValue) && templateValue !== globalValue;
	});
	if (template.documentType === "reminder") {
		const templateReminderTexts = template.reminderTexts || {};
		const globalReminderTexts = globalText.reminderTexts || {};
		if ([
			"stage1",
			"stage2",
			"stage3"
		].some((stage) => hasText(templateReminderTexts[stage]) && templateReminderTexts[stage]?.trim() !== globalReminderTexts[stage]?.trim())) return "custom";
	}
	return hasCustomText ? "custom" : "global";
}
//#endregion
//#region src/utils/documentTemplateProfiles.ts
/** Schrift, die ein Design mitbringt, solange keine andere gewählt wurde. */
const designDefaultFonts = {
	classic: "helvetica",
	modern: "helvetica",
	minimal: "helvetica",
	elegant: "times",
	bold: "helvetica"
};
const defaultDocumentDesign = {
	layout: "classic",
	accentColor: "#2563eb",
	fontFamily: "helvetica",
	logoMode: "company",
	showPaymentInformation: true,
	showFooter: true
};
const legacyLayoutMap = {
	classic: "classic",
	modern: "modern",
	minimal: "minimal",
	elegant: "elegant",
	bold: "bold",
	editorial: "elegant",
	compact: "minimal",
	air: "minimal",
	split: "modern",
	frame: "classic"
};
const fontFamilies = [
	"helvetica",
	"times",
	"courier"
];
function isHexColor(value) {
	return Boolean(value && /^#[0-9a-f]{6}$/i.test(value));
}
function normalizeDocumentLayout(layout) {
	return layout && legacyLayoutMap[layout] || defaultDocumentDesign.layout;
}
function selectTemplate(templates, documentType) {
	const candidates = templates.filter((template) => template.documentType === documentType);
	return candidates.find((template) => template.isDefault) || candidates[0];
}
/** Liest das Design einer Vorlage und ergänzt fehlende oder ungültige Werte. */
function documentDesignFromTemplate(template) {
	const layout = normalizeDocumentLayout(template?.layout);
	return {
		layout,
		accentColor: isHexColor(template?.accentColor) ? template.accentColor : defaultDocumentDesign.accentColor,
		fontFamily: template?.fontFamily && fontFamilies.includes(template.fontFamily) ? template.fontFamily : designDefaultFonts[layout],
		logoMode: template?.logoMode === "none" ? "none" : "company",
		showPaymentInformation: template?.showPaymentInformation ?? true,
		showFooter: template?.showFooter ?? true
	};
}
/**
* Das gemeinsame Design steht an der Standardvorlage für Rechnungen. Ältere
* Daten mit abweichenden Layouts je Dokumentart erscheinen damit einheitlich.
*/
function getDocumentDesign(company) {
	return documentDesignFromTemplate(selectTemplate(company.documentTemplates || [], "invoice"));
}
function resolveDocumentTemplate(company, documentType) {
	const selected = selectTemplate(company.documentTemplates || [], documentType);
	const textDefaults = resolveDocumentTextTemplate(company, documentType);
	const textMode = selected ? getDocumentTemplateTextMode(company, selected) : "global";
	const isCustom = textMode === "custom";
	return {
		...selected,
		id: selected?.id || `${documentType}-default`,
		documentType,
		name: selected?.name || "Standardlayout",
		...getDocumentDesign(company),
		textMode,
		subject: isCustom ? selected?.subject ?? textDefaults.subject : textDefaults.subject,
		introText: isCustom ? selected?.introText ?? textDefaults.introText : textDefaults.introText,
		closingText: isCustom ? selected?.closingText ?? textDefaults.closingText : textDefaults.closingText,
		paymentTerms: isCustom ? selected?.paymentTerms ?? textDefaults.paymentTerms : textDefaults.paymentTerms,
		reminderTexts: isCustom ? {
			...textDefaults.reminderTexts,
			...selected?.reminderTexts
		} : textDefaults.reminderTexts
	};
}
//#endregion
//#region src/utils/invoicePeriod.ts
/** Liefert einen stabilen lokalen YYYY-MM-DD-Schlüssel für Rechnungstage. */
function toDateInputValue(value) {
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) return "";
		return [
			value.getFullYear(),
			String(value.getMonth() + 1).padStart(2, "0"),
			String(value.getDate()).padStart(2, "0")
		].join("-");
	}
	if (typeof value !== "string" || !value) return "";
	const isoDate = value.match(/^(\d{4}-\d{2}-\d{2})/);
	if (isoDate) return isoDate[1];
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) return "";
	return toDateInputValue(parsed);
}
//#endregion
//#region src/utils/serviceDate.ts
/** Effektives Leistungsdatum als stabiles date-only-Format. */
function resolveServiceDate(invoice) {
	return toDateInputValue(invoice.serviceDate) || toDateInputValue(invoice.issueDate);
}
/** True wenn kein abweichendes Leistungsdatum gesetzt ist. */
function serviceDateMatchesIssueDate(invoice) {
	if (invoice.serviceDate == null) return true;
	const service = toDateInputValue(invoice.serviceDate);
	const issue = toDateInputValue(invoice.issueDate);
	return !service || !issue || service === issue;
}
/** PDF-Metadatenfeld für § 14 Abs. 4 Nr. 6 UStG. */
function buildServiceDatePdfField(invoice, locale, dateFormat) {
	if (serviceDateMatchesIssueDate(invoice)) return {
		label: "Leistungsdatum:",
		value: "entspricht Rechnungsdatum"
	};
	return {
		label: "Leistungsdatum:",
		value: formatDate(resolveServiceDate(invoice), locale, dateFormat)
	};
}
//#endregion
//#region src/utils/terminology.ts
const profileDefinitions = {
	customers: {
		id: "customers",
		label: "Kunden",
		description: "Klassische Kunden- und Auftraggeberbeziehungen",
		entity: {
			navLabel: "Kunden",
			singular: "Kunde",
			plural: "Kunden",
			genitive: "Kunden",
			accusative: "Kunden",
			dative: "Kunden",
			numberLabel: "Kundennummer",
			numberShortLabel: "Kunden-Nr.",
			managementLabel: "Kundenverwaltung",
			dataLabel: "Kundendaten",
			newLabel: "Neuer Kunde",
			editLabel: "Kunde bearbeiten",
			deleteLabel: "Kunden löschen",
			searchPlaceholder: "Kunden suchen...",
			noResults: "Keine Kunden gefunden",
			createLabel: "Kunde erstellen",
			specificLabel: "kundenspezifische",
			specificOptionLabel: "Kundenspezifisch",
			addressLabel: "Kundenanschrift",
			signatureLabel: "Kundenunterschrift",
			emailMissingMessage: "Kunde hat keine E-Mail-Adresse hinterlegt."
		},
		work: {
			navLabel: "Aufträge",
			singular: "Auftrag",
			plural: "Aufträge",
			numberLabel: "Auftragsnummer",
			numberShortLabel: "Auftrags-Nr.",
			managementLabel: "Auftragsmanagement",
			searchPlaceholder: "Aufträge suchen...",
			noResults: "Keine Aufträge gefunden",
			newLabel: "Neuer Auftrag",
			editLabel: "Auftrag bearbeiten",
			deleteLabel: "Auftrag löschen",
			descriptionLabel: "Auftragsbeschreibung",
			confirmationLabel: "Auftragsbestätigung",
			confirmationPluralLabel: "Auftragsbestätigungen"
		},
		organization: {
			dataLabel: "Firmendaten",
			nameLabel: "Firmenname",
			nameInDativeLabel: "Firmennamen",
			logoLabel: "Firmenlogo",
			iconLabel: "Firmen-Icon"
		}
	},
	mandants: {
		id: "mandants",
		label: "Mandanten",
		description: "Mandantenverwaltung für Kanzleien und beratende Berufe",
		entity: {
			navLabel: "Mandanten",
			singular: "Mandant",
			plural: "Mandanten",
			genitive: "Mandanten",
			accusative: "Mandanten",
			dative: "Mandanten",
			numberLabel: "Mandantennummer",
			numberShortLabel: "Mandanten-Nr.",
			managementLabel: "Mandantenverwaltung",
			dataLabel: "Mandantendaten",
			newLabel: "Neuer Mandant",
			editLabel: "Mandant bearbeiten",
			deleteLabel: "Mandanten löschen",
			searchPlaceholder: "Mandanten suchen...",
			noResults: "Keine Mandanten gefunden",
			createLabel: "Mandant erstellen",
			specificLabel: "mandantenspezifische",
			specificOptionLabel: "Mandantenspezifisch",
			addressLabel: "Mandantenanschrift",
			signatureLabel: "Mandantenunterschrift",
			emailMissingMessage: "Mandant hat keine E-Mail-Adresse hinterlegt."
		},
		work: {
			navLabel: "Mandate",
			singular: "Mandat",
			plural: "Mandate",
			numberLabel: "Mandatsnummer",
			numberShortLabel: "Mandats-Nr.",
			managementLabel: "Mandatsverwaltung",
			searchPlaceholder: "Mandate suchen...",
			noResults: "Keine Mandate gefunden",
			newLabel: "Neues Mandat",
			editLabel: "Mandat bearbeiten",
			deleteLabel: "Mandat löschen",
			descriptionLabel: "Mandatsbeschreibung",
			confirmationLabel: "Mandatsbestätigung",
			confirmationPluralLabel: "Mandatsbestätigungen"
		},
		organization: {
			dataLabel: "Kanzleidaten",
			nameLabel: "Kanzleiname",
			nameInDativeLabel: "Kanzleinamen",
			logoLabel: "Kanzleilogo",
			iconLabel: "Kanzlei-Icon"
		}
	},
	patients: {
		id: "patients",
		label: "Patienten",
		description: "Patienten- und Behandlungsverwaltung für Praxen",
		entity: {
			navLabel: "Patienten",
			singular: "Patient",
			plural: "Patienten",
			genitive: "Patienten",
			accusative: "Patienten",
			dative: "Patienten",
			numberLabel: "Patientennummer",
			numberShortLabel: "Patienten-Nr.",
			managementLabel: "Patientenverwaltung",
			dataLabel: "Patientendaten",
			newLabel: "Neuer Patient",
			editLabel: "Patient bearbeiten",
			deleteLabel: "Patienten löschen",
			searchPlaceholder: "Patienten suchen...",
			noResults: "Keine Patienten gefunden",
			createLabel: "Patient erstellen",
			specificLabel: "patientenspezifische",
			specificOptionLabel: "Patientenspezifisch",
			addressLabel: "Patientenanschrift",
			signatureLabel: "Patientenunterschrift",
			emailMissingMessage: "Patient hat keine E-Mail-Adresse hinterlegt."
		},
		work: {
			navLabel: "Behandlungen",
			singular: "Behandlung",
			plural: "Behandlungen",
			numberLabel: "Behandlungsnummer",
			numberShortLabel: "Behandlungs-Nr.",
			managementLabel: "Behandlungsverwaltung",
			searchPlaceholder: "Behandlungen suchen...",
			noResults: "Keine Behandlungen gefunden",
			newLabel: "Neue Behandlung",
			editLabel: "Behandlung bearbeiten",
			deleteLabel: "Behandlung löschen",
			descriptionLabel: "Behandlungsbeschreibung",
			confirmationLabel: "Behandlungsbestätigung",
			confirmationPluralLabel: "Behandlungsbestätigungen"
		},
		organization: {
			dataLabel: "Praxisdaten",
			nameLabel: "Praxisname",
			nameInDativeLabel: "Praxisnamen",
			logoLabel: "Praxislogo",
			iconLabel: "Praxis-Icon"
		}
	},
	students: {
		id: "students",
		label: "Schüler / Träger",
		description: "Schüler-, Kurs- und Trägerverwaltung für Bildungseinrichtungen",
		entity: {
			navLabel: "Schüler / Träger",
			singular: "Schüler / Träger",
			plural: "Schüler / Träger",
			genitive: "Schüler-/Träger",
			accusative: "Schüler / Träger",
			dative: "Schüler / Träger",
			numberLabel: "Schüler-/Trägernummer",
			numberShortLabel: "Schüler-/Träger-Nr.",
			managementLabel: "Schüler-/Trägerverwaltung",
			dataLabel: "Schüler-/Trägerdaten",
			newLabel: "Neuer Schüler / neuer Träger",
			editLabel: "Schüler / Träger bearbeiten",
			deleteLabel: "Schüler / Träger löschen",
			searchPlaceholder: "Schüler / Träger suchen...",
			noResults: "Keine Schüler oder Träger gefunden",
			createLabel: "Schüler / Träger erstellen",
			specificLabel: "schüler-/trägerspezifische",
			specificOptionLabel: "Schüler-/Trägerspezifisch",
			addressLabel: "Anschrift",
			signatureLabel: "Unterschrift",
			emailMissingMessage: "Für diesen Schüler bzw. Träger ist keine E-Mail-Adresse hinterlegt."
		},
		work: {
			navLabel: "Unterricht / Kurse",
			singular: "Unterricht / Kurs",
			plural: "Unterricht / Kurse",
			numberLabel: "Kursnummer",
			numberShortLabel: "Kurs-Nr.",
			managementLabel: "Unterrichtsverwaltung",
			searchPlaceholder: "Unterricht und Kurse suchen...",
			noResults: "Kein Unterricht und keine Kurse gefunden",
			newLabel: "Neuer Kurs",
			editLabel: "Unterricht / Kurs bearbeiten",
			deleteLabel: "Unterricht / Kurs löschen",
			descriptionLabel: "Unterrichts-/Kursbeschreibung",
			confirmationLabel: "Kursbestätigung",
			confirmationPluralLabel: "Kursbestätigungen"
		},
		organization: {
			dataLabel: "Einrichtungsdaten",
			nameLabel: "Einrichtungsname",
			nameInDativeLabel: "Einrichtungsnamen",
			logoLabel: "Einrichtungslogo",
			iconLabel: "Einrichtungs-Icon"
		}
	},
	clients: {
		id: "clients",
		label: "Klienten",
		description: "Klienten- und Beratungsverwaltung für soziale und beratende Angebote",
		entity: {
			navLabel: "Klienten",
			singular: "Klient",
			plural: "Klienten",
			genitive: "Klienten",
			accusative: "Klienten",
			dative: "Klienten",
			numberLabel: "Klientennummer",
			numberShortLabel: "Klienten-Nr.",
			managementLabel: "Klientenverwaltung",
			dataLabel: "Klientendaten",
			newLabel: "Neuer Klient",
			editLabel: "Klient bearbeiten",
			deleteLabel: "Klienten löschen",
			searchPlaceholder: "Klienten suchen...",
			noResults: "Keine Klienten gefunden",
			createLabel: "Klient erstellen",
			specificLabel: "klientenspezifische",
			specificOptionLabel: "Klientenspezifisch",
			addressLabel: "Klientenanschrift",
			signatureLabel: "Klientenunterschrift",
			emailMissingMessage: "Klient hat keine E-Mail-Adresse hinterlegt."
		},
		work: {
			navLabel: "Beratungen",
			singular: "Beratung",
			plural: "Beratungen",
			numberLabel: "Beratungsnummer",
			numberShortLabel: "Beratungs-Nr.",
			managementLabel: "Beratungsverwaltung",
			searchPlaceholder: "Beratungen suchen...",
			noResults: "Keine Beratungen gefunden",
			newLabel: "Neue Beratung",
			editLabel: "Beratung bearbeiten",
			deleteLabel: "Beratung löschen",
			descriptionLabel: "Beratungsbeschreibung",
			confirmationLabel: "Beratungsbestätigung",
			confirmationPluralLabel: "Beratungsbestätigungen"
		},
		organization: {
			dataLabel: "Meine Daten",
			nameLabel: "Mein Name",
			nameInDativeLabel: "eigenen Namen",
			logoLabel: "Mein Logo",
			iconLabel: "Mein Icon"
		}
	}
};
const profilePreviewColors = {
	customers: {
		accent: "#2563eb",
		secondary: "#64748b",
		accentSoft: "#dbeafe",
		accentWash: "#eff6ff"
	},
	mandants: {
		accent: "#7c3aed",
		secondary: "#6d5bbd",
		accentSoft: "#ede9fe",
		accentWash: "#f5f3ff"
	},
	patients: {
		accent: "#0f9f9a",
		secondary: "#4b7f7b",
		accentSoft: "#ccfbf1",
		accentWash: "#f0fdfa"
	},
	students: {
		accent: "#f97316",
		secondary: "#b45309",
		accentSoft: "#ffedd5",
		accentWash: "#fff7ed"
	},
	clients: {
		accent: "#db3764",
		secondary: "#9f365c",
		accentSoft: "#fce7f3",
		accentWash: "#fff1f2"
	}
};
Object.values(profileDefinitions).map((profile) => ({
	...profile,
	preview: profilePreviewColors[profile.id]
}));
function getTerminology(profile) {
	if (profile && profile in profileDefinitions) return profileDefinitions[profile];
	return profileDefinitions.customers;
}
new Set("1A AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XI YE YT ZA ZM ZW".split(" "));
/** Behandlung, Hinweistext und Kennzeichen für eine Rechnung samt Kunde (SO-104). */
function invoiceTaxContext(invoice, customer, isSmallBusiness) {
	const treatment = resolveInvoiceVatTreatment({
		items: invoice.items,
		vatTreatment: invoice.vatTreatment ?? null,
		customer,
		isSmallBusiness
	});
	const info = invoiceVatTreatmentInfo(treatment);
	return {
		treatment,
		clause: info?.clause ?? "",
		category: info ? info.xmlCategory : null,
		showBuyerVatId: info ? info.xmlCategory !== "O" : true,
		showSellerVatId: info ? info.sellerVatId : true
	};
}
//#endregion
//#region src/utils/pdf/invoiceDocument.ts
/**
* Rechnung und Gutschrift als PDF: Inhalt vorbereiten und zeichnen.
*
* Dieses Modul nutzt keine Browser-APIs. Der Browser verwendet es über
* `pdfGenerator.ts`, der Server über `serverInvoicePdf.ts` und das daraus
* erzeugte Bundle in `backend/utils/pdf/`. Änderungen hier ändern beide Wege;
* danach `node scripts/build-server-pdf.mjs` ausführen.
*/
const LEGACY_REPRINT_TITLE = "Kopie / Neudruck – kein Originalbeleg";
const LEGACY_REPRINT_NOTICE = "Diese Rechnung wurde aus einem anderen Programm übernommen und hier im aktuellen Layout neu gedruckt. Rechnungsnummer, Rechnungsdatum und gespeicherte Beträge werden unverändert aus den übernommenen Rechnungsdaten wiedergegeben. Maßgeblich bleibt das ursprünglich ausgestellte Dokument; diese Kopie / dieser Neudruck ist kein zweites Original und keine neue Rechnung. Positionen und Steuersätze können aus den übernommenen Daten rekonstruiert sein; für Einzelpositionen und Rundungen gilt das Original.";
function mergeCurrentInvoiceLayout(snapshotCompany, currentCompany) {
	const currentLayout = resolveDocumentTemplate(currentCompany, "invoice");
	const layoutFields = {
		layout: currentLayout.layout,
		accentColor: currentLayout.accentColor,
		fontFamily: currentLayout.fontFamily,
		logoMode: currentLayout.logoMode,
		showPaymentInformation: currentLayout.showPaymentInformation,
		showFooter: currentLayout.showFooter
	};
	const savedTemplates = snapshotCompany.documentTemplates || [];
	const snapshotSelectedIndex = savedTemplates.findIndex((template) => template.documentType === "invoice" && template.isDefault) >= 0 ? savedTemplates.findIndex((template) => template.documentType === "invoice" && template.isDefault) : savedTemplates.findIndex((template) => template.documentType === "invoice");
	const documentTemplates = [...savedTemplates];
	if (snapshotSelectedIndex >= 0) documentTemplates[snapshotSelectedIndex] = {
		...documentTemplates[snapshotSelectedIndex],
		...layoutFields,
		isDefault: true
	};
	else documentTemplates.push({
		id: "legacy-reprint-current-layout",
		documentType: "invoice",
		name: currentLayout.name,
		isDefault: true,
		...layoutFields
	});
	return {
		...snapshotCompany,
		documentTemplates
	};
}
const SMALL_BUSINESS_CLAUSE = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet (Kleinunternehmerregelung).";
function renderSettings(template) {
	return {
		design: template.layout,
		font: template.fontFamily,
		accentColor: template.accentColor,
		showLogo: template.logoMode !== "none",
		showFooter: template.showFooter,
		showBankDetails: template.showPaymentInformation
	};
}
function documentFormatters(company) {
	const locale = company.locale || "de-DE";
	const quantityFormat = new Intl.NumberFormat(getNumberLocale(locale, company.numberFormat), { maximumFractionDigits: 3 });
	return {
		locale,
		money: (value) => formatCurrency(value, locale, company.numberFormat, company.currency),
		quantity: (value) => Number.isFinite(value) ? quantityFormat.format(value) : "",
		date: (value) => formatDate(value, locale, company.dateFormat)
	};
}
/** Kundennummer und USt-IdNr. des Empfängers für den Informationsblock. */
function customerMetaFields(company, customer) {
	const terminology = getTerminology(company.terminologyProfile);
	return [customer.customerNumber ? {
		label: terminology.entity.numberShortLabel.replace(/:\s*$/, ""),
		value: customer.customerNumber
	} : null, customer.taxId ? {
		label: "Ihre USt-IdNr.",
		value: customer.taxId
	} : null].filter((field) => Boolean(field));
}
function itemColumns(showDiscounts) {
	return [
		{
			label: "Pos.",
			width: 11
		},
		{ label: "Beschreibung" },
		{
			label: "Menge",
			width: 17,
			align: "right"
		},
		{
			label: "Einzelpreis",
			width: 25,
			align: "right"
		},
		...showDiscounts ? [{
			label: "Rabatt",
			width: 19,
			align: "right"
		}] : [],
		{
			label: "MwSt.",
			width: 14,
			align: "right"
		},
		{
			label: "Gesamt",
			width: 27,
			align: "right"
		}
	];
}
function taxLines(breakdown, totalTax, money) {
	const rates = Object.keys(breakdown).filter((rate) => Number(rate) > 0).sort((a, b) => Number(a) - Number(b));
	const lines = rates.map((rate) => ({
		label: `MwSt. (${rate}%)`,
		value: money(breakdown[Number(rate)].taxAmount)
	}));
	if (rates.length > 1) lines.push({
		label: "MwSt. gesamt",
		value: money(totalTax)
	});
	return lines;
}
/**
* Zeichnet ein vorbereitetes Dokument auf eine beliebige Fläche: jsPDF für
* die Datei, eine Aufzeichnung für die sofortige Vorschau.
*/
async function drawPreparedDocument(surface, prepared, renderOptions) {
	await renderBusinessDocument(surface, prepared.model, renderSettings(prepared.template), prepared.company, renderOptions);
}
/**
* Erzeugt das PDF eines vorbereiteten Dokuments. Browser und Server nutzen
* diese eine Stelle, damit beide dasselbe Dokument erzeugen. Die Schriften
* kommen vom Aufrufer: im Browser über das Netz, auf dem Server aus dem Ordner.
*/
async function outputDocument(prepared, embedFonts, renderOptions) {
	const pdf = new jsPDF({
		putOnlyUsedFonts: true,
		compress: true
	});
	await embedFonts(pdf, prepared.template.fontFamily);
	pdf.setProperties({
		title: [prepared.model.title, prepared.model.number].filter(Boolean).join(" "),
		creator: "SoloOffice"
	});
	await drawPreparedDocument(pdf, prepared, renderOptions);
	return pdf;
}
/**
* Löst Snapshot und Neudruck einer Rechnung auf. Ausgestellte Rechnungen
* zeigen immer die beim Ausstellen eingefrorenen Firmen- und Empfängerdaten.
*/
function resolveInvoiceDocumentOptions(invoice, options) {
	const isLegacyReprint = invoice.origin === "imported" && options.legacyReprint === true;
	if (isLegacyReprint && options.format !== "pdf") throw new Error("Für die Zweitschrift einer übernommenen Rechnung ist nur ein PDF möglich, keine E-Rechnung.");
	if (isLegacyReprint && invoice.documentSnapshot?.version !== 1) throw new Error("Für den Neudruck fehlt der historische Firmen- und Empfänger-Snapshot. Bitte verwenden Sie das Originaldokument.");
	if (invoice.documentSnapshot?.version === 1) {
		const snapshotCompany = invoice.documentSnapshot.company;
		return {
			isLegacyReprint,
			options: {
				...options,
				company: isLegacyReprint ? mergeCurrentInvoiceLayout(snapshotCompany, options.company) : snapshotCompany,
				customer: invoice.documentSnapshot.customer
			}
		};
	}
	return {
		options,
		isLegacyReprint
	};
}
/** Inhalt einer Rechnung oder Gutschrift; Snapshot und Neudruck sind bereits aufgelöst. */
function prepareInvoiceDocument(invoice, options, isLegacyReprint = false) {
	const { company, customer } = options;
	const format = documentFormatters(company);
	const terminology = getTerminology(company.terminologyProfile);
	const template = resolveDocumentTemplate(company, "invoice");
	const isCreditNote = invoice.documentType === "credit_note";
	const issueDate = new Date(invoice.issueDate);
	const dueDate = new Date(invoice.dueDate);
	const isImmediatePayment = Math.ceil((dueDate.getTime() - issueDate.getTime()) / 864e5) <= 0;
	const serviceDate = buildServiceDatePdfField(invoice, format.locale, company.dateFormat);
	const showDiscounts = company.discountsEnabled !== false && checkHasDiscounts(invoice.items);
	const rows = [...invoice.items].sort((a, b) => (a.order || 0) - (b.order || 0)).map((item, index) => {
		let description = item.description;
		if (isLegacyReprint && description.toLocaleLowerCase().startsWith(`rechnung ${invoice.invoiceNumber}`.toLocaleLowerCase())) description = "Importierter Gesamtbetrag – keine Einzelpositionen überliefert";
		if (item.jobNumber) description = `${description} (${terminology.work.singular}: ${item.jobNumber})`;
		const discountAmount = item.discountAmount || 0;
		const discount = discountAmount > 0 ? item.discountType === "percentage" ? `${item.discountValue}%` : format.money(item.discountValue || 0) : "–";
		const itemTotal = isLegacyReprint && Number.isFinite(item.total) ? item.total : item.quantity * item.unitPrice - discountAmount;
		return [
			String(index + 1),
			description,
			format.quantity(item.quantity),
			format.money(item.unitPrice),
			...showDiscounts ? [discount] : [],
			`${item.taxRate}%`,
			format.money(itemTotal)
		];
	});
	const itemDiscountAmount = invoice.items?.reduce((sum, item) => sum + (item.discountAmount || 0), 0) || 0;
	const globalDiscountAmount = invoice.globalDiscountAmount || 0;
	const totalLines = [{
		label: "Zwischensumme",
		value: format.money(invoice.subtotal)
	}];
	if (itemDiscountAmount !== 0) totalLines.push({
		label: "Artikelrabatte",
		value: format.money(-itemDiscountAmount),
		tone: "negative"
	});
	if (globalDiscountAmount !== 0) totalLines.push({
		label: "Gesamtrabatt",
		value: format.money(-globalDiscountAmount),
		tone: "negative"
	});
	if (itemDiscountAmount !== 0 || globalDiscountAmount !== 0) totalLines.push({
		label: "Nettobetrag",
		value: format.money(invoice.subtotal - itemDiscountAmount - globalDiscountAmount)
	});
	if (isLegacyReprint) {
		if (Number(invoice.taxAmount) !== 0) totalLines.push({
			label: "Steuerbetrag",
			value: format.money(invoice.taxAmount)
		});
	} else totalLines.push(...taxLines(calculateTaxBreakdown(invoice.items, invoice), invoice.taxAmount, format.money));
	const paymentInfo = getEffectivePaymentInformation(company);
	const paymentTerms = template.paymentTerms || paymentInfo.paymentTerms;
	const prepaid = invoice.prepaidOn ? `Der Betrag ist bereits bezahlt (${format.date(`${String(invoice.prepaidOn).slice(0, 10)}T12:00:00`)}). Bitte nicht überweisen.` : "";
	const payment = !prepaid && template.showPaymentInformation && paymentInfo.bankAccount ? {
		heading: "Zahlungsinformationen",
		emphasis: isImmediatePayment ? company.immediatePaymentClause : void 0,
		intro: paymentTerms || "Bitte überweisen Sie den Betrag auf folgendes Konto:",
		fields: [
			{
				label: "Kontoinhaber",
				value: paymentInfo.accountHolder || company.name
			},
			{
				label: "IBAN",
				value: paymentInfo.bankAccount
			},
			...paymentInfo.bic ? [{
				label: "BIC",
				value: paymentInfo.bic
			}] : [],
			...paymentInfo.bankName ? [{
				label: "Bank",
				value: paymentInfo.bankName
			}] : [],
			{
				label: "Verwendungszweck",
				value: invoice.invoiceNumber
			}
		]
	} : void 0;
	const documentNotes = [
		invoice.referenceInvoiceNumber ? `Bezug zur Rechnung: ${invoice.referenceInvoiceNumber}` : "",
		invoice.creditNoteReason ? `Grund: ${invoice.creditNoteReason}` : "",
		invoice.notes || ""
	].filter(Boolean).join("\n");
	return {
		model: {
			title: isCreditNote ? "Gutschrift" : "Rechnung",
			number: invoice.invoiceNumber,
			meta: [
				{
					label: isCreditNote ? "Gutschrift-Nr." : "Rechnungs-Nr.",
					value: invoice.invoiceNumber
				},
				{
					label: "Datum",
					value: format.date(invoice.issueDate)
				},
				{
					label: serviceDate.label.replace(/:\s*$/, ""),
					value: serviceDate.value
				},
				...prepaid ? [] : [{
					label: "Fällig am",
					value: isImmediatePayment ? "sofort" : format.date(invoice.dueDate)
				}],
				...customerMetaFields(company, customer)
			],
			recipient: customer,
			notice: isLegacyReprint ? {
				title: LEGACY_REPRINT_TITLE,
				text: LEGACY_REPRINT_NOTICE
			} : void 0,
			intro: template.introText,
			table: {
				columns: itemColumns(showDiscounts),
				rows
			},
			totals: {
				lines: totalLines,
				grand: {
					label: "Gesamtbetrag",
					value: format.money(invoice.total)
				}
			},
			clauses: !isLegacyReprint && hasOnlyZeroTaxRate(invoice.items) ? [company.isSmallBusiness ? SMALL_BUSINESS_CLAUSE : invoiceTaxContext(invoice, customer, false).clause || "Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG)."] : [],
			notes: documentNotes ? {
				heading: "Anmerkungen",
				text: documentNotes
			} : void 0,
			payment,
			texts: [prepaid || (template.showPaymentInformation && !payment ? paymentTerms || "" : ""), template.closingText || ""]
		},
		template,
		company
	};
}
//#endregion
//#region src/utils/pdf/serverInvoicePdf.ts
var InvoicePdfError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.name = "InvoicePdfError";
		this.code = code;
	}
};
/**
* Erwartet die Rechnung in der Form, die auch die API ausliefert. Gezeichnet
* wird ausschließlich mit dem beim Ausstellen eingefrorenen Snapshot.
*/
async function renderInvoicePdf(invoice, loadImage, embedFonts) {
	if (invoice.origin === "imported") throw new InvoicePdfError("imported_invoice", "Für übernommene Rechnungen gilt das hinterlegte Original.");
	const snapshot = invoice.documentSnapshot;
	if (snapshot?.version !== 1) throw new InvoicePdfError("snapshot_missing", "Der Rechnung fehlen die eingefrorenen Firmen- und Empfängerdaten.");
	const { options, isLegacyReprint } = resolveInvoiceDocumentOptions(invoice, {
		format: "pdf",
		company: snapshot.company,
		customer: snapshot.customer
	});
	const pdf = await outputDocument(prepareInvoiceDocument(invoice, options, isLegacyReprint), embedFonts, {
		loadImage,
		strictImages: true
	});
	return new Uint8Array(pdf.output("arraybuffer"));
}
//#endregion
export { InvoicePdfError, renderInvoicePdf };

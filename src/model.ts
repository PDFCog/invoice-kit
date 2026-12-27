/** Typed EN 16931 invoice model (v1 core subset). Amounts are decimal strings-free numbers in major units. */
export type CurrencyCode = string; // ISO 4217
export type CiiProfile = "factur-x-en16931" | "zugferd-en16931" | "xrechnung";
/** UBL 2.1 output profiles: plain EN 16931, XRechnung (UBL syntax) and Peppol BIS Billing 3.0. */
export type UblProfile = "ubl-en16931" | "xrechnung-ubl" | "peppol-bis-billing";
/** Every output profile, CII and UBL. */
export type Profile = CiiProfile | UblProfile;
export type VatCategory = "S" | "Z" | "E" | "AE" | "K" | "G" | "O";
export interface Contact {
  name?: string; // BT-41 / BT-56
  phone?: string; // BT-42 / BT-57
  email?: string; // BT-43 / BT-58
}
export interface ElectronicAddress {
  id: string; // BT-34 / BT-49 endpoint id
  scheme: string; // EAS code list (e.g. "EM", "0204", "9930")
}
export interface Party {
  name: string;
  vatId?: string;
  taxRegistration?: string;
  address: { street?: string; city?: string; postalCode?: string; country: string };
  /** Electronic address with scheme "EM" (legacy shortcut; ignored on write when electronicAddress is set). */
  email?: string;
  legalId?: string;
  /** Contact (BG-6 seller / BG-9 buyer). Required for the seller in XRechnung. */
  contact?: Contact;
  /** Endpoint id + scheme (BT-34 seller / BT-49 buyer). Required in XRechnung. */
  electronicAddress?: ElectronicAddress;
}
export interface InvoiceLine {
  id: string;
  name: string;
  quantity: number;
  unitCode?: string; // UN/ECE Rec 20, default C62
  unitPrice: number; // net
  vatCategory: VatCategory;
  vatRate: number; // percent
  lineNet?: number; // derived if absent
  /** VAT exemption reason text (BT-120) of the breakdown this line falls into. Needed for E, AE, K, G, O (or the code). */
  exemptionReason?: string;
  /** VAT exemption reason code (BT-121), e.g. VATEX-EU-IC. */
  exemptionReasonCode?: string;
}
export interface Invoice {
  number: string;
  issueDate: string; // YYYY-MM-DD
  dueDate?: string;
  /** Actual delivery date (BT-72); written as the issue date when absent. */
  deliveryDate?: string;
  /** Deliver-to country code (BT-80); required for category K (BR-IC-12). */
  deliveryCountry?: string;
  /** Deliver-to city (BT-77) and post code (BT-78); XRechnung requires both whenever deliveryCountry is given (BR-DE-10/11). */
  deliveryCity?: string;
  deliveryPostalCode?: string;
  /** UNTDID 1001 document type code, as text (a JSON number is accepted): 380 invoice, 381 credit note, 384, 389, 326, 383 ... any code of the EN 16931 list is read and checked. Missing, null or empty is 380. */
  typeCode?: string | number;
  /** Set by readCii() when the file has no TypeCode (BR-02). Not part of the JSON input. */
  typeCodeMissing?: boolean;
  currency: CurrencyCode;
  buyerReference?: string; // required by XRechnung
  seller: Party;
  buyer: Party;
  lines: InvoiceLine[];
  paymentMeans?: { code: string; iban?: string; bic?: string };
  totals?: {
    lineNet: number; taxBasis: number; taxTotal: number; grandTotal: number; due?: number;
    /** The VAT breakdown rows (BG-23) as a file declares them. Read from XML; when present, check() compares every row, and the header tax total must be their exact sum. */
    rows?: { category: VatCategory; rate: number; basis: number; tax: number; exemptionReason?: string; exemptionReasonCode?: string }[];
  };
}

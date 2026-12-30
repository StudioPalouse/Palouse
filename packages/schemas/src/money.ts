/** Currencies in use, by their ISO 4217 code. */
export const CURRENCIES =
  "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW".split(
    " ",
  );
export const COST_PERIODS = ["month", "quarter", "year"] as const;
export type CostPeriod = (typeof COST_PERIODS)[number];
export const COST_PERIOD_LABEL: Record<CostPeriod, string> = { month: "Month", quarter: "Quarter", year: "Year" };
/** The amount is a whole number of the currency's smallest unit, such as cents, so nothing is lost to rounding. */
export type Cost = { amount: number; currency: string; period: CostPeriod };
/** Ten trillion cents. Well inside what a number holds exactly. */
export const COST_MAX = 10_000_000_000_000;

const NO_DECIMALS = "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split(" ");
const THREE_DECIMALS = "BHD IQD JOD KWD LYD OMR TND".split(" ");
/** Kept here and not asked of the platform, because an amount that's saved must never start to mean something else. */
export const decimalsOf = (currency: string) =>
  NO_DECIMALS.includes(currency) ? 0 : THREE_DECIMALS.includes(currency) ? 3 : 2;

/** 120050 cents is "1200.50". */
export function amountText({ amount, currency }: Pick<Cost, "amount" | "currency">): string {
  const decimals = decimalsOf(currency);
  if (!decimals) return String(amount);
  const digits = String(amount).padStart(decimals + 1, "0");
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}
/** Reads "1,200.50" as 120050 cents. Null if it isn't an amount in that currency. */
export function parseAmount(text: string, currency: string): number | null {
  const found = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/.exec(text.trim());
  if (!found) return null;
  const decimals = decimalsOf(currency);
  const fraction = found[2] ?? "";
  // "1200.00" is fine for yen, and "1200.50" isn't.
  if (/[1-9]/.test(fraction.slice(decimals))) return null;
  const amount = Number(found[1]?.replaceAll(",", "") + fraction.slice(0, decimals).padEnd(decimals, "0"));
  return amount <= COST_MAX ? amount : null;
}
/** "1200.50 USD a year", for the activity log. */
export const costText = (cost: Cost) => `${amountText(cost)} ${cost.currency} a ${cost.period}`;

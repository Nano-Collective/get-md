import { selectAll } from "css-select";
import { type Element, isTag } from "domhandler";
import { getAttributeValue, getChildren, textContent } from "domutils";
import { parseDocument } from "htmlparser2";

export type XmlDocument = ReturnType<typeof parseDocument>;
export type XmlElement = Element;

/** Parse XML with the same htmlparser2 tree cheerio/slim used in xmlMode. */
export function parseXml(xml: string): XmlDocument {
  return parseDocument(xml, { xmlMode: true });
}

export function selectXml(
  selector: string,
  context: XmlDocument | XmlElement,
): XmlElement[] {
  return selectAll(selector, context, { xmlMode: true });
}

export function childElements(element: XmlElement): XmlElement[] {
  return getChildren(element).filter(isTag);
}

export { getAttributeValue, textContent };

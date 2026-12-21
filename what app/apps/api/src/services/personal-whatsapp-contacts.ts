import type { Contact } from "baileys";

export type NormalizedPersonalContact = {
  providerContactId: string;
  phoneNumber: string | null;
  displayName: string | null;
  profilePictureUrl: string | null | undefined;
  isInAddressBook: boolean | undefined;
};

function normalizeJid(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const separator = trimmed.lastIndexOf("@");
  if (separator < 0) {
    const digits = trimmed.replace(/^\+/, "");
    return /^\d{5,20}$/.test(digits) ? `${digits}@s.whatsapp.net` : undefined;
  }

  const server = trimmed.slice(separator + 1).toLowerCase();
  if (server !== "s.whatsapp.net" && server !== "lid") return undefined;
  const user = trimmed.slice(0, separator);
  const normalizedUser = server === "s.whatsapp.net" ? user.split(":", 1)[0] : user;
  if (!normalizedUser || (server === "s.whatsapp.net" && !/^\d+$/.test(normalizedUser))) return undefined;
  return `${normalizedUser}@${server}`;
}

function firstName(...values: Array<string | undefined>): string | null {
  return values.map((value) => value?.trim()).find((value) => value) ?? null;
}

export function normalizePersonalContact(
  contact: Partial<Contact>,
  ownJid?: string
): NormalizedPersonalContact | null {
  const id = normalizeJid(contact.id);
  const phoneJid = normalizeJid(contact.phoneNumber);
  const own = normalizeJid(ownJid);
  const providerContactId = phoneJid?.endsWith("@s.whatsapp.net") ? phoneJid : id ?? phoneJid;
  if (!providerContactId || (own && (providerContactId === own || id === own || phoneJid === own))) return null;

  const phoneNumber = phoneJid?.endsWith("@s.whatsapp.net")
    ? phoneJid.slice(0, phoneJid.indexOf("@"))
    : id?.endsWith("@s.whatsapp.net")
      ? id.slice(0, id.indexOf("@"))
      : null;
  const name = firstName(contact.name, contact.notify, contact.verifiedName, contact.username);
  let profilePictureUrl: string | null | undefined;
  if (contact.imgUrl === null) {
    profilePictureUrl = null;
  } else if (contact.imgUrl && contact.imgUrl !== "changed") {
    try {
      profilePictureUrl = new URL(contact.imgUrl).protocol === "https:" ? contact.imgUrl : undefined;
    } catch {
      profilePictureUrl = undefined;
    }
  }

  return {
    providerContactId,
    phoneNumber,
    displayName: name?.slice(0, 200) ?? null,
    profilePictureUrl,
    isInAddressBook: contact.name === undefined ? undefined : Boolean(contact.name.trim())
  };
}

const namespace = '/[A-Z0-9_]+/'
const identifier = '[A-Z_][A-Z0-9_]*'
const customer = `(?:[ZY][A-Z0-9_]*|${namespace}[A-Z0-9_]+)`

export const objectIdentifier = `(?:${namespace})?[A-Z0-9_]+`
export const methodIdentifier = `(?:${identifier}(?:~${identifier})?|${namespace}${identifier}~${identifier})`
export const customerName = new RegExp(`^${customer}$`)
export const methodName = new RegExp(`^${methodIdentifier}$`)
export const sourceObject = new RegExp(`^(REPORT|INCLUDE|INTERFACE|CLASS|FUNCTION):(${customer})$`)
export const readableSourceObject = new RegExp(`^(REPORT|INCLUDE|INTERFACE|CLASS|FUNCTION):(${objectIdentifier})$`)
export const abapFileName = (name) => name.toLowerCase().replaceAll('/', '#')

export function normalizeCustomerNamespaces(values) {
  if (values === undefined) return []
  if (!Array.isArray(values) || values.length > 32 || values.some((value) =>
      typeof value !== 'string' || !/^\/[A-Z0-9_]{1,30}\/$/i.test(value.trim()))) {
    throw new Error('Укажите пространства имён заказчика в формате /NAMESPACE/.')
  }
  return [...new Set(values.map((value) => value.trim().toUpperCase()))].sort()
}

export function allowedCustomerNamespaces(profile) {
  return profile?.verification === 'verified' ? normalizeCustomerNamespaces(profile.allowedNamespaces) : []
}

export function isCustomerWriteName(name, profile) {
  if (typeof name !== 'string' || !customerName.test(name)) return false
  if (!name.startsWith('/')) return true
  const prefix = name.slice(0, name.indexOf('/', 1) + 1)
  return allowedCustomerNamespaces(profile).includes(prefix)
}

export async function verifyNamespaceSupport(name, list) {
  if (!name?.startsWith('/')) return
  const schema = (await list()).find((tool) => tool.name === 'sap_create_package')?.inputSchema
  const pattern = schema?.properties?.packageName?.pattern
  // Wave 1A exposes both namespaced package names and the super-package field.
  if (!schema?.properties?.superPackage || !pattern || !new RegExp(pattern, 'u').test(name)) {
    throw new Error('Обновите адаптер SAP для записи объектов в пространстве имён заказчика.')
  }
}

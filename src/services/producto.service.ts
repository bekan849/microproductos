import { supabaseAdmin } from "../lib/supabase";

export type ProductoEstado = "ACTIVO" | "INACTIVO";

export type ProductoCreate = {
  nombre: string;
  descripcion?: string | null;
  idcategoria: string;
  idmarca: string;
  urlimagen?: string | null;
  precioventa?: number;
  preciomayor?: number;
  estado?: ProductoEstado;
};

export type ProductoUpdate = {
  nombre?: string;
  descripcion?: string | null;
  idcategoria?: string;
  idmarca?: string;
  urlimagen?: string | null;
  precioventa?: number;
  preciomayor?: number;
  estado?: ProductoEstado;
};

export type ProductoListQuery = {
  marca?: string;
  categoria?: string;
  precioMin?: number;
  precioMax?: number;
  q?: string;
  idcategoria?: string;
  idmarca?: string;
  estado?: ProductoEstado;
  soloConStock?: boolean | string;
  page?: number;
  limit?: number;
  orderBy?: "creado_en" | "nombre" | "stock" | "precioventa";
  order?: "asc" | "desc";
};

const PRODUCTO_SELECT = `
  idproducto,
  codigoprod,
  nombre,
  descripcion,
  idcategoria,
  idmarca,
  stock,
  urlimagen,
  precioventa,
  preciomayor,
  estado,
  creado_en,
  categorias:categorias ( idcategoria, nombre ),
  marcas:marcas ( idmarca, nombre )
`;

function normalizeName(name: string) {
  return String(name ?? "").trim().toUpperCase();
}

function normalizeText(value?: string | null) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function normalizeForCode(text: string) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9\s]/gi, "")
    .trim()
    .toUpperCase();
}

function buildCodePrefix(nombreProducto: string, nombreMarca: string) {
  const nombre = normalizeForCode(nombreProducto).replace(/\s+/g, "");
  const marca = normalizeForCode(nombreMarca).replace(/\s+/g, "");

  const parteProducto = nombre.slice(0, 2).padEnd(2, "X");
  const parteMarca = marca.slice(0, 1).padEnd(1, "X");

  return `${parteProducto}${parteMarca}`;
}

function parseUniqueMessage(errorMessage: string) {
  if (errorMessage.toLowerCase().includes("duplicate")) {
    return "Registro duplicado: verifica nombre y/o código del producto.";
  }
  return errorMessage;
}

function validarPrecio(value: unknown, label: string) {
  const precio = Number(value ?? 0);

  if (!Number.isFinite(precio) || precio < 0) {
    throw new Error(`${label} inválido`);
  }

  return precio;
}

async function obtenerMarcaPorId(idmarca: string) {
  const { data, error } = await supabaseAdmin
    .from("marcas")
    .select("idmarca, nombre")
    .eq("idmarca", idmarca)
    .single();

  if (error || !data) {
    throw new Error("No se encontró la marca del producto");
  }

  return data;
}

async function generarCodigoProducto(
  nombreProducto: string,
  idmarca: string
): Promise<string> {
  const marca = await obtenerMarcaPorId(idmarca);
  const prefix = buildCodePrefix(nombreProducto, marca.nombre);

  const { data, error } = await supabaseAdmin
    .from("productos")
    .select("codigoprod")
    .ilike("codigoprod", `${prefix}-%`);

  if (error) throw new Error(error.message);

  let maxCorrelativo = 0;

  for (const item of data ?? []) {
    const codigo = String(item.codigoprod ?? "");
    const [, correlativoRaw] = codigo.split("-");
    const correlativo = Number(correlativoRaw ?? 0);

    if (Number.isFinite(correlativo) && correlativo > maxCorrelativo) {
      maxCorrelativo = correlativo;
    }
  }

  const siguiente = String(maxCorrelativo + 1).padStart(5, "0");
  return `${prefix}-${siguiente}`;
}

export async function sincronizarEstadoProductoPorStock(idproducto: string) {
  const { data: producto, error } = await supabaseAdmin
    .from("productos")
    .select("idproducto, stock, estado")
    .eq("idproducto", idproducto)
    .single();

  if (error || !producto) {
    throw new Error(`No se encontró el producto ${idproducto}`);
  }

  const stock = Number(producto.stock ?? 0);
  const nuevoEstado = stock > 0 ? "ACTIVO" : "INACTIVO";

  if (producto.estado === nuevoEstado) return producto;

  const { data, error: updateError } = await supabaseAdmin
    .from("productos")
    .update({ estado: nuevoEstado })
    .eq("idproducto", idproducto)
    .select("idproducto, stock, estado")
    .single();

  if (updateError) throw new Error(updateError.message);

  return data;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");
const searchKey = (text: string) =>
  text.trim().toLowerCase().normalize("NFD").replace(/\u0301/g, "").normalize("NFC").replace(/\s+/g, " ");

const vowels: Record<string, string> = { a: "[aá]", e: "[eé]", i: "[ií]", o: "[oó]", u: "[uú]" };
function literalRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[aeiou]/g, c => vowels[c]);
}

function productPattern(term: string) {
  const key = searchKey(term);
  const words = key.split(" ").filter((word, i, all) =>
    !i || i === all.length - 1 || !["de", "del", "la", "el"].includes(word));
  // En una consulta unida no sabemos dónde estaba el espacio original.
  // Acotar la expansión para no generar URLs excesivas con textos largos.
  const gap = "[ -]*(de[l]? +|la +|el +)?";
  if (words.length === 1 && /^[a-zñ0-9]{2,24}$/.test(key)) {
    return Array.from(key, literalRegex).join(gap);
  }
  return words.map(literalRegex).join(gap);
}

async function matchingCategories(text: string) {
  const key = searchKey(text);
  // Admitir vocales acentuadas en la consulta y verificar el nombre completo después.
  const prefix = escapeLike(key).replace(/[aeiou]/g, "_");
  const { data, error } = await supabaseAdmin.from("categorias")
    .select("idcategoria,nombre").ilike("nombre", prefix + "%");
  if (error) throw new Error(error.message);
  const names = new Set([key, key + (/[aeiou]$/.test(key) ? "s" : "es")]);
  return (data ?? []).filter(c => names.has(searchKey(c.nombre))).map(c => c.idcategoria);
}

export async function listarProductos(query: ProductoListQuery) {
  for (const price of [query.precioMin, query.precioMax]) {
    if (price !== undefined && (!Number.isFinite(price) || price < 0)) throw new Error("Precio inválido: debe ser un número mayor o igual a cero");
  }
  if (query.precioMin !== undefined && query.precioMax !== undefined && query.precioMin > query.precioMax) throw new Error("El precio mínimo no puede superar el máximo");
  const page = Math.max(1, Number(query.page ?? 1));
  const limitRaw = Number(query.limit ?? 20);
  const limit = Math.min(Math.max(limitRaw, 1), 5000);

  const from = (page - 1) * limit;
  const to = from + limit - 1;

  const orderByMap: Record<
    string,
    "creado_en" | "nombre" | "stock" | "precioventa"
  > = {
    creado_en: "creado_en",
    nombre: "nombre",
    stock: "stock",
    precioventa: "precioventa",
  };

  const orderBy = orderByMap[query.orderBy ?? "creado_en"] ?? "creado_en";
  const ascending = (query.order ?? "desc").toLowerCase() === "asc";

  let q = supabaseAdmin
    .from("productos_list_view")
    .select(
      `
      idproducto,
      codigoprod,
      nombre,
      descripcion,
      stock,
      urlimagen,
      precioventa,
      preciomayor,
      estado,
      creado_en,
      idcategoria,
      idmarca,
      categoria_nombre,
      marca_nombre
      `,
      { count: "exact" }
    )
    .order(orderBy, { ascending })
    .order("idproducto", { ascending: true })
    .range(from, to);

  const literalPattern = (value: string) => "%" + escapeLike(value.trim()) + "%";
  const category = query.categoria?.trim();
  const term = query.q?.trim();
  if (category) {
    const exact = literalRegex(searchKey(category)).replace(/ /g, " +");
    q = q.filter("categoria_nombre", "imatch", "^ *" + exact + " *$");
  }
  const ids = term && !category && !query.idcategoria && !/\s/.test(term)
    ? await matchingCategories(term) : [];
  if (ids.length) q = q.in("idcategoria", ids);
  if (query.marca?.trim()) q = q.ilike("marca_nombre", literalPattern(query.marca));
  if (query.precioMin !== undefined) q = q.gte("precioventa", query.precioMin);
  if (query.precioMax !== undefined) q = q.lte("precioventa", query.precioMax);
  if (query.idcategoria) q = q.eq("idcategoria", query.idcategoria);
  if (query.idmarca) q = q.eq("idmarca", query.idmarca);
  if (query.estado) q = q.eq("estado", query.estado);

  if (String(query.soloConStock) === "true") {
    q = q.gt("stock", 0);
  }

  if (term && !ids.length) {
    const pattern = JSON.stringify(productPattern(term));
    q = q.or(["nombre", "codigoprod", "descripcion", "categoria_nombre", "marca_nombre"]
      .map(field => field + ".imatch." + pattern).join(","));
  }

  const { data, error, count } = await q;

  if (error) throw new Error(error.message);

  const total = count ?? 0;

  return {
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
    data: data ?? [],
  };
}

export async function obtenerProductoPorId(idproducto: string) {
  const { data, error } = await supabaseAdmin
    .from("productos")
    .select(PRODUCTO_SELECT)
    .eq("idproducto", idproducto)
    .single();

  if (error) throw new Error(error.message);
  return data;
}

export async function crearProducto(payload: ProductoCreate) {
  const nombre = normalizeName(payload.nombre);

  if (!nombre) throw new Error("nombre es obligatorio");
  if (!payload.idcategoria) throw new Error("idcategoria es obligatorio");
  if (!payload.idmarca) throw new Error("idmarca es obligatorio");

  const precioventa = validarPrecio(payload.precioventa, "precioventa");
  const preciomayor = validarPrecio(payload.preciomayor, "preciomayor");

  if (
    payload.estado &&
    payload.estado !== "ACTIVO" &&
    payload.estado !== "INACTIVO"
  ) {
    throw new Error("estado inválido (ACTIVO | INACTIVO)");
  }

  const codigoprod = await generarCodigoProducto(nombre, payload.idmarca);

  const insertRow = {
    codigoprod,
    nombre,
    descripcion: normalizeText(payload.descripcion),
    idcategoria: payload.idcategoria,
    idmarca: payload.idmarca,
    stock: 0,
    urlimagen: normalizeText(payload.urlimagen),
    precioventa,
    preciomayor,
    estado: "INACTIVO",
  };

  const { data, error } = await supabaseAdmin
    .from("productos")
    .insert([insertRow])
    .select(PRODUCTO_SELECT)
    .single();

  if (error) throw new Error(parseUniqueMessage(error.message));
  return data;
}

export async function actualizarProducto(
  idproducto: string,
  payload: ProductoUpdate
) {
  if (!idproducto) throw new Error("Falta idproducto");

  const update: Record<string, any> = {};

  if (payload.nombre !== undefined) {
    const nombre = normalizeName(payload.nombre);
    if (!nombre) throw new Error("nombre no puede quedar vacío");
    update.nombre = nombre;
  }

  if (payload.descripcion !== undefined) {
    update.descripcion = normalizeText(payload.descripcion);
  }

  if (payload.idcategoria !== undefined) {
    if (!payload.idcategoria) throw new Error("idcategoria inválido");
    update.idcategoria = payload.idcategoria;
  }

  if (payload.idmarca !== undefined) {
    if (!payload.idmarca) throw new Error("idmarca inválido");
    update.idmarca = payload.idmarca;
  }

  if (payload.urlimagen !== undefined) {
    update.urlimagen = normalizeText(payload.urlimagen);
  }

  if (payload.precioventa !== undefined) {
    update.precioventa = validarPrecio(payload.precioventa, "precioventa");
  }

  if (payload.preciomayor !== undefined) {
    update.preciomayor = validarPrecio(payload.preciomayor, "preciomayor");
  }

  if (payload.estado !== undefined) {
    if (payload.estado !== "ACTIVO" && payload.estado !== "INACTIVO") {
      throw new Error("estado inválido (ACTIVO | INACTIVO)");
    }

    update.estado = payload.estado;
  }

  if (Object.keys(update).length === 0) {
    throw new Error("No hay campos para actualizar");
  }

  const { data, error } = await supabaseAdmin
    .from("productos")
    .update(update)
    .eq("idproducto", idproducto)
    .select(PRODUCTO_SELECT)
    .single();

  if (error) throw new Error(parseUniqueMessage(error.message));
  return data;
}

export async function setEstadoProducto(
  idproducto: string,
  estado: ProductoEstado
) {
  if (estado !== "ACTIVO" && estado !== "INACTIVO") {
    throw new Error("estado inválido (ACTIVO | INACTIVO)");
  }

  const { data, error } = await supabaseAdmin
    .from("productos")
    .update({ estado })
    .eq("idproducto", idproducto)
    .select(PRODUCTO_SELECT)
    .single();

  if (error) throw new Error(error.message);
  return data;
}

export async function eliminarProducto(idproducto: string) {
  if (!idproducto) throw new Error("Falta idproducto");

  const { data, error } = await supabaseAdmin
    .from("productos")
    .delete()
    .eq("idproducto", idproducto)
    .select(PRODUCTO_SELECT)
    .single();

  if (error) throw new Error(error.message);
  return data;
}

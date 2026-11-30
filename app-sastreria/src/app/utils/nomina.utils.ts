/**
 * Lo que gana el empleado por un ítem: el valor fijo de comisión si lo tiene
 * (confecciones) o valor × % de comisión (arreglos y el resto), menos los
 * insumos de confección que se le cobran. Misma regla que el backend
 * (src/utils/nomina.utils.js).
 */
export function valorEmpleadoItem(item: any): number {
  const comision = item.valorComision != null
    ? Number(item.valorComision)
    : Number(item.valor ?? 0) * Number(item.comisionEmpleado ?? 0) / 100;
  return comision - insumosItem(item);
}

/** Insumos de confección que se le cobran al empleado por el ítem (0 si no hay). */
export function insumosItem(item: any): number {
  return Number(item?.valorInsumos ?? 0);
}

/** El ítem es de un pedido de confección. */
export function esConfeccionItem(item: any): boolean {
  return /confecci/i.test(item?.nombreTipoPedido ?? '');
}

/**
 * Monto que puede ver un empleado/asistente: en confecciones, solo lo que se
 * le paga al empleado (el valor de la prenda es reservado del Admin); en el
 * resto, el valor del ítem como siempre.
 */
export function montoVisibleEmpleado(item: any): number {
  return esConfeccionItem(item) ? valorEmpleadoItem(item) : Number(item.valor ?? 0);
}

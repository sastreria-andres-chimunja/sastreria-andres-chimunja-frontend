import { Component, OnInit, OnDestroy, ViewChild, ElementRef, NgZone } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormControl } from '@angular/forms';
import { Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { PedidoService } from '../../../core/services/pedido.service';
import { MetodoPagoService } from '../../../core/services/metodos-pago.service';
import { ItemPedidoService } from '../../../core/services/item-pedido.service';
import { EmpleadoService } from '../../../core/services/empleado.service';
import { ReciboService } from '../../../core/services/recibo.service';
import { ImagenService } from '../../../core/services/imagen.service';
import { FiltroFechaPedidosService } from '../../../core/services/filtro-fecha-pedidos.service';
import { Pedido } from '../../../shared/models/Pedido';
import { Empleado } from '../../../shared/models/Empleado';
import { dateToString } from '../../../utils/date.utils';
import { AuthService } from '../../../core/services/auth.service';
import { PagarItemDialogComponent, PagarItemDialogData } from '../pagar-item-dialog/pagar-item-dialog.component';
import {
  AsignarEmpleadoDialogComponent,
  AsignarEmpleadoDialogData,
} from '../asignar-empleado-dialog/asignar-empleado-dialog.component';
import Swal from 'sweetalert2';

type TabTipoPedido = 'arreglo' | 'confeccion';

// Un solo formateador: crearlo en cada llamada (varias por tarjeta y por
// ciclo de detección de cambios) era de lo más costoso de la pantalla.
const FORMATO_COP = new Intl.NumberFormat('es-CO', {
  style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 0,
});

@Component({
  selector: 'app-pedidos-list',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatIconModule,
    MatTooltipModule,
    MatDatepickerModule,
    MatFormFieldModule,
    MatInputModule,
    PagarItemDialogComponent,
    AsignarEmpleadoDialogComponent,
  ],
  templateUrl: './pedidos-list.component.html',
  styleUrl: './pedidos-list.component.css',
})
export class PedidosListComponent implements OnInit, OnDestroy {
  pedidos: Pedido[] = [];
  pedidosFiltrados: Pedido[] = [];
  busqueda = '';
  filtroEstado: string | null = null;
  tabTipo: TabTipoPedido = 'arreglo';

  filtroFechaAbierto = false;
  filtroFechaActivo = false;
  fechaInicioCtrl = new FormControl<Date | null>(null);
  fechaFinCtrl = new FormControl<Date | null>(null);

  metodosPago: any[] = [];
  empleados: Empleado[] = [];
  cupo: { limite: number; asignadoHoy: number; disponible: number } | null = null;

  resumenVisible = true;
  toggleResumen(): void { this.resumenVisible = !this.resumenVisible; }

  // Galería de fotos de referencia (ampliar al tocar), mismo patrón que "Mis ítems"
  pedidoGaleria: Pedido | null = null;
  fotoActivaIdx = 0;

  constructor(
    private pedidoService: PedidoService,
    private router: Router,
    private authService: AuthService,
    private dialog: MatDialog,
    private metodoPagoService: MetodoPagoService,
    private itemPedidoService: ItemPedidoService,
    private empleadoService: EmpleadoService,
    private reciboService: ReciboService,
    private imagenService: ImagenService,
    private filtroFechaService: FiltroFechaPedidosService,
    private zone: NgZone,
  ) {}

  ngOnInit(): void {
    // Restaura la fecha elegida antes de salir a editar un pedido -- si no,
    // Angular recrea este componente al volver y el filtro se perdía.
    if (this.filtroFechaService.activo) {
      this.fechaInicioCtrl.setValue(this.filtroFechaService.desde);
      this.fechaFinCtrl.setValue(this.filtroFechaService.hasta);
      this.filtroFechaActivo = true;
    }
    this.cargarPedidos();
    this.metodoPagoService.listarMetodosPago().subscribe((r: any) => {
      this.metodosPago = r.metodosPago ?? [];
    });
    this.empleadoService.getAll().subscribe((r: any) => {
      // Solo activos -- este listado alimenta el diálogo de "Asignar
      // empleado" (elegir a quién asignarle trabajo nuevo), no tiene
      // sentido ofrecer empleados inactivos ahí.
      this.empleados = (r.empleados ?? []).filter((e: Empleado) => e.activo);
    });
    this.cargarCupo();
  }

  cargarCupo(): void {
    this.itemPedidoService.getCupoDia().subscribe({
      next: (r) => { this.cupo = r; },
      error: () => { this.cupo = null; },
    });
  }

  // Operario solo ve los pedidos donde tiene ítems asignados
  get idEmpleadoFiltro(): number | undefined {
    return this.authService.esOperario()
      ? (this.authService.getIdEmpleado() ?? undefined)
      : undefined;
  }

  get puedeCrearPedido(): boolean {
    return !this.authService.esOperario();
  }

  /**
   * Revertir Entregado→Terminado sigue siendo Admin y Asistente (como ya
   * era); revertir Terminado→Asignado y Asignado→Pendiente son solo Admin.
   */
  puedeRevertir(p: Pedido): boolean {
    if (this.estadoClase(p) === 'entregado') {
      return this.authService.esAdmin() || this.authService.esAsistente();
    }
    if (this.esTerminado(p) || this.estadoClase(p) === 'asignado') {
      return this.authService.esAdmin();
    }
    return false;
  }

  cargarPedidos(): void {
    const inicio = this.fechaInicioCtrl.value ? dateToString(this.fechaInicioCtrl.value) : undefined;
    const fin = this.fechaFinCtrl.value ? dateToString(this.fechaFinCtrl.value) : undefined;
    this.pedidoService.listar(inicio, fin, this.idEmpleadoFiltro).subscribe((resp: any) => {
      this.pedidos = resp.pedidos;
      this.aplicarBusqueda();
    });
  }

  // ── Tab tipo de pedido ────────────────────────────────────────
  /** Pedidos del tab activo -- se recalcula en aplicarBusqueda(), no en cada
   * ciclo de detección de cambios (antes era un getter que recorría todos los
   * pedidos varias veces por cada clic). */
  pedidosDelTab: Pedido[] = [];

  private calcular_countTabArreglo(): number {
    return this.pedidos.filter((p) => this.perteneceATab(p, 'arreglo')).length;
  }

  private calcular_countTabConfeccion(): number {
    return this.pedidos.filter((p) => this.perteneceATab(p, 'confeccion')).length;
  }

  cambiarTab(tab: TabTipoPedido): void {
    this.tabTipo = tab;
    this.filtroEstado = null;
    this.aplicarBusqueda();
  }

  private perteneceATab(p: Pedido, tab: TabTipoPedido): boolean {
    const nombre = (p.nombreTipoPedido ?? '').toLowerCase();
    return tab === 'arreglo' ? nombre.includes('arreglo') : nombre.includes('confecci');
  }

  aplicarBusqueda(): void {
    this.pedidosDelTab = this.pedidos.filter((p) => this.perteneceATab(p, this.tabTipo));
    let resultado = [...this.pedidosDelTab];

    // Los pedidos "No realizado" quedan ocultos salvo que se active ese filtro a propósito
    if (this.filtroEstado !== 'no-realizado') {
      resultado = resultado.filter((p) => !this.esNoRealizado(p));
    }

    // Texto
    const q = this.busqueda.toLowerCase().trim();
    if (q) {
      resultado = resultado.filter((p) =>
        (p.nombreCliente ?? '').toLowerCase().includes(q) ||
        String(p.idPedido).includes(q)
      );
    }

    // Estado/filtro de tarjeta
    if (this.filtroEstado) {
      const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
      resultado = resultado.filter((p) => {
        const nombre = (p.nombreEstado ?? '').toLowerCase();
        switch (this.filtroEstado) {
          case 'pendiente':  return nombre.includes('pendiente');
          case 'asignado':   return nombre.includes('asignad');
          case 'terminado':  return nombre.includes('terminad');
          case 'terminado-vencido': return this.esTerminadoVencido(p);
          case 'entregado':  return this.esEntregado(p);
          case 'no-realizado': return this.esNoRealizado(p);
          case 'por-vencer': {
            if (this.esEntregado(p) || this.esTerminado(p)) return false;
            const limite = new Date(hoy); limite.setDate(limite.getDate() + 7);
            const fe = this.parseFechaEntrega(p.fechaEntrega);
            return fe >= hoy && fe <= limite;
          }
          case 'vencido': {
            if (this.esEntregado(p) || this.esTerminado(p)) return false;
            return this.parseFechaEntrega(p.fechaEntrega) < hoy;
          }
          default: return true;
        }
      });
    }

    this.pedidosFiltrados = resultado;
    this.cantidadVisible = PedidosListComponent.TARJETAS_POR_TANDA;
    this.actualizarVisibles();
    this.recalcularResumen();
  }

  // ── Render por tandas ──────────────────────────────────────
  // Dibujar ~2.000 tarjetas de una vez hacía lenta la apertura (sobre todo en
  // celular): se muestran de a 30 y se agregan más al acercarse al final
  // (o con el botón "Ver más").
  static readonly TARJETAS_POR_TANDA = 30;
  cantidadVisible = PedidosListComponent.TARJETAS_POR_TANDA;
  pedidosVisibles: Pedido[] = [];
  private observador?: IntersectionObserver;

  @ViewChild('sentinela') set sentinela(el: ElementRef<HTMLElement> | undefined) {
    this.observador?.disconnect();
    if (!el || typeof IntersectionObserver === 'undefined') return;
    this.observador = new IntersectionObserver((entradas) => {
      if (entradas.some((e) => e.isIntersecting)) this.zone.run(() => this.mostrarMas());
    }, { rootMargin: '600px' });
    this.observador.observe(el.nativeElement);
  }

  get hayMas(): boolean { return this.cantidadVisible < this.pedidosFiltrados.length; }

  mostrarMas(): void {
    if (!this.hayMas) return;
    this.cantidadVisible += PedidosListComponent.TARJETAS_POR_TANDA;
    this.actualizarVisibles();
  }

  private actualizarVisibles(): void {
    this.pedidosVisibles = this.pedidosFiltrados.slice(0, this.cantidadVisible);
  }

  trackPedido = (_: number, p: Pedido) => p.idPedido;

  ngOnDestroy(): void { this.observador?.disconnect(); }

  // ── Contadores del resumen (calculados una vez por carga/filtro) ──
  countTabArreglo = 0; countTabConfeccion = 0;
  total = 0; noRealizados = 0; pendientes = 0; asignados = 0; terminados = 0;
  valorTerminados = 0; porVencer = 0; vencidos = 0; entregados = 0;
  terminadosVencidos = 0; valorTotalListado = 0;

  private recalcularResumen(): void {
    this.countTabArreglo = this.calcular_countTabArreglo();
    this.countTabConfeccion = this.calcular_countTabConfeccion();
    this.total = this.calcular_total();
    this.noRealizados = this.calcular_noRealizados();
    this.pendientes = this.calcular_pendientes();
    this.asignados = this.calcular_asignados();
    this.terminados = this.calcular_terminados();
    this.valorTerminados = this.calcular_valorTerminados();
    this.porVencer = this.calcular_porVencer();
    this.vencidos = this.calcular_vencidos();
    this.entregados = this.calcular_entregados();
    this.terminadosVencidos = this.calcular_terminadosVencidos();
    this.valorTotalListado = this.calcular_valorTotalListado();
  }

  setFiltro(filtro: string | null): void {
    // Clic en Total o clic en el filtro ya activo → limpiar
    this.filtroEstado = (filtro === null || this.filtroEstado === filtro) ? null : filtro;
    this.aplicarBusqueda();
  }

  onBusqueda(event: Event): void {
    this.busqueda = (event.target as HTMLInputElement).value;
    this.aplicarBusqueda();
  }

  toggleFiltroFecha(): void { this.filtroFechaAbierto = !this.filtroFechaAbierto; }

  aplicarFiltroFecha(): void {
    this.filtroFechaActivo = !!(this.fechaInicioCtrl.value || this.fechaFinCtrl.value);
    this.filtroFechaAbierto = false;
    this.filtroFechaService.guardar(this.fechaInicioCtrl.value, this.fechaFinCtrl.value);
    this.cargarPedidos();
  }

  /** Atajo: filtra por la fecha de hoy (desde y hasta = hoy). */
  filtrarHoy(): void {
    const hoy = new Date();
    this.fechaInicioCtrl.setValue(hoy);
    this.fechaFinCtrl.setValue(hoy);
    this.aplicarFiltroFecha();
  }

  limpiarFiltroFecha(): void {
    this.fechaInicioCtrl.reset();
    this.fechaFinCtrl.reset();
    this.filtroFechaActivo = false;
    this.filtroFechaAbierto = false;
    this.filtroFechaService.limpiar();
    this.cargarPedidos();
  }

  irACrear(): void { this.router.navigate(['/app/pedidos/crear'], { queryParams: { tipo: this.tabTipo } }); }
  irAEditar(p: Pedido): void { this.router.navigate(['/app/pedidos/editar', p.idPedido]); }

  abrirDialogoPago(p: Pedido, event: Event): void {
    event.stopPropagation();
    this.itemPedidoService.listarPorPedido(p.idPedido!).subscribe((r: any) => {
      const items = (r.items ?? []).map((it: any) => ({
        descripcion: String(it.descripcion ?? ''),
        valor: Number(it.valor ?? 0),
      }));
      const data: PagarItemDialogData = {
        idPedido:         p.idPedido!,
        valorTotalPedido: p.valorTotal ?? 0,
        nombreCliente:    p.nombreCliente ?? '',
        telefonoCliente:  p.telefonoCliente,
        metodosPago:      this.metodosPago,
        items,
        fechaEntrega:     p.fechaEntrega ?? undefined,
        tokenPublico:     p.tokenPublico,
      };
      const ref = this.dialog.open(PagarItemDialogComponent, {
        data,
        maxWidth:   '95vw',
        maxHeight:  '92vh',
        panelClass: 'nomina-dialog-panel',
        autoFocus:  false,
      });
      // Sin esto, registrar o eliminar un abono ahí adentro no se reflejaba
      // en la tarjeta del pedido hasta recargar la página a mano -- el
      // saldo/abono quedaban desactualizados en la lista aunque el cambio
      // ya estuviera guardado (y visible en Movimientos, etc.).
      ref.afterClosed().subscribe(() => this.cargarPedidos());
    });
  }

  abrirDialogoAsignar(p: Pedido, event: Event): void {
    event.stopPropagation();
    this.itemPedidoService.listarPorPedido(p.idPedido!).subscribe((r: any) => {
      const items = (r.items ?? []).map((it: any) => ({
        idItemPedido: it.idItemPedido,
        descripcion: String(it.descripcion ?? ''),
      }));
      const data: AsignarEmpleadoDialogData = {
        idPedido: p.idPedido!,
        nombreCliente: p.nombreCliente ?? '',
        items,
        empleados: this.empleados,
      };
      const ref = this.dialog.open(AsignarEmpleadoDialogComponent, {
        data,
        maxWidth: '95vw',
        maxHeight: '92vh',
        autoFocus: false,
      });
      ref.afterClosed().subscribe((asignado) => {
        if (asignado) { this.cargarPedidos(); this.cargarCupo(); }
      });
    });
  }

  /**
   * Revierte un pedido un paso hacia atrás: Entregado→Terminado (Admin/
   * Asistente), Terminado→Asignado o Asignado→Pendiente (estas dos últimas
   * solo Admin). El backend decide cuál de las tres aplica según el estado
   * actual del pedido -- deshace también el abono automático consolidado al
   * entregar (si lo hubo) en el primer caso, y desasigna el empleado de
   * cada ítem en el último (Pendiente significa justamente "sin empleado").
   */
  revertirEstado(p: Pedido, event: Event): void {
    event.stopPropagation();
    const aEntregado = this.estadoClase(p) === 'entregado';
    const aAsignado = this.estadoClase(p) === 'asignado';
    const estadoDestino = aEntregado ? 'Terminado' : aAsignado ? 'Pendiente' : 'Asignado';
    Swal.fire({
      title: `¿Revertir a ${estadoDestino}?`,
      html:
        `El pedido #${p.idPedido} volverá al estado <b>${estadoDestino}</b>.` +
        (aEntregado && p.fechaEntregado
          ? '<br><br>El abono automático que se generó al entregarlo se eliminará y el saldo quedará pendiente otra vez.'
          : '') +
        (aAsignado
          ? '<br><br>El empleado asignado a cada ítem se quitará (Pendiente significa que todavía no tiene a quién).'
          : ''),
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#d97706',
      cancelButtonColor: '#6B7280',
      confirmButtonText: 'Sí, revertir',
      cancelButtonText: 'Cancelar',
    }).then((result) => {
      if (!result.isConfirmed) return;
      this.pedidoService.revertirEstado(p.idPedido!).subscribe({
        next: () => {
          this.cargarPedidos();
          Swal.fire({
            title: 'Revertido',
            text: `El pedido #${p.idPedido} volvió a ${estadoDestino}.`,
            icon: 'success',
            confirmButtonColor: '#2563eb',
          });
        },
        error: (err) => {
          Swal.fire({
            title: 'No se pudo revertir',
            text: err?.error?.error ?? 'Ocurrió un error inesperado.',
            icon: 'error',
            confirmButtonColor: '#d33',
          });
        },
      });
    });
  }

  // ── Galería de fotos de referencia ────────────────────────────
  getImageUrl(ruta: string): string {
    return this.imagenService.getUrl(ruta);
  }

  abrirGaleria(p: Pedido, event: Event, idx = 0): void {
    event.stopPropagation();
    if (!p.fotos?.length) return;
    this.pedidoGaleria = p;
    this.fotoActivaIdx = idx;
  }

  cerrarGaleria(): void {
    this.pedidoGaleria = null;
    this.fotoActivaIdx = 0;
  }

  fotoAnterior(event: Event): void {
    event.stopPropagation();
    if (!this.pedidoGaleria?.fotos?.length) return;
    this.fotoActivaIdx =
      (this.fotoActivaIdx - 1 + this.pedidoGaleria.fotos.length) % this.pedidoGaleria.fotos.length;
  }

  fotoSiguiente(event: Event): void {
    event.stopPropagation();
    if (!this.pedidoGaleria?.fotos?.length) return;
    this.fotoActivaIdx = (this.fotoActivaIdx + 1) % this.pedidoGaleria.fotos.length;
  }

  /** Avisa por WhatsApp que el pedido completo (todos sus ítems) ya está terminado. */
  enviarRecordatorio(p: Pedido, event: Event): void {
    event.stopPropagation();
    if (!p.telefonoCliente) return;
    const texto =
      `*SASTRERÍA ANDRÉS CHIMUNJA*\n` +
      `Tu pedido está terminado.`;
    this.reciboService.abrirChatWhatsAppTexto(p.telefonoCliente, texto);
  }

  // ── Resumen (dentro del tab activo) ─────────────────────────
  private calcular_total(): number {
    return this.pedidosDelTab.filter((p) => !this.esNoRealizado(p)).length;
  }

  private calcular_noRealizados(): number {
    return this.pedidosDelTab.filter((p) => this.esNoRealizado(p)).length;
  }

  private calcular_pendientes(): number {
    return this.pedidosDelTab.filter(
      (p) => (p.nombreEstado ?? '').toLowerCase().includes('pendiente')
    ).length;
  }

  private calcular_asignados(): number {
    return this.pedidosDelTab.filter(
      (p) => (p.nombreEstado ?? '').toLowerCase().includes('asignad')
    ).length;
  }

  private calcular_terminados(): number {
    return this.pedidosDelTab.filter(
      (p) => (p.nombreEstado ?? '').toLowerCase().includes('terminad')
    ).length;
  }

  private calcular_valorTerminados(): number {
    return this.pedidosDelTab
      .filter((p) => (p.nombreEstado ?? '').toLowerCase().includes('terminad'))
      .reduce((acc, p) => acc + Number(p.valorTotal ?? 0), 0);
  }

  private calcular_porVencer(): number {
    const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    const limite = new Date(hoy); limite.setDate(limite.getDate() + 7);
    return this.pedidosDelTab.filter((p) => {
      if (this.esEntregado(p) || this.esCancelado(p) || this.esTerminado(p) || this.esNoRealizado(p)) return false;
      const fe = this.parseFechaEntrega(p.fechaEntrega);
      return fe >= hoy && fe <= limite;
    }).length;
  }

  private calcular_vencidos(): number {
    const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    return this.pedidosDelTab.filter((p) => {
      if (this.esEntregado(p) || this.esCancelado(p) || this.esTerminado(p) || this.esNoRealizado(p)) return false;
      return this.parseFechaEntrega(p.fechaEntrega) < hoy;
    }).length;
  }

  private calcular_entregados(): number {
    return this.pedidosDelTab.filter((p) => this.esEntregado(p)).length;
  }

  /** Terminados cuya fecha de entrega quedó más de 30 días atrás — nunca se entregaron. */
  private calcular_terminadosVencidos(): number {
    return this.pedidosDelTab.filter((p) => this.esTerminadoVencido(p)).length;
  }

  /**
   * Suma del valor total de los pedidos que están visibles con el filtro/
   * búsqueda/tab actual -- excluye los ya Terminados (trabajo ya hecho, no
   * es "valor pendiente por hacer" del día/rango filtrado). Queda en $0
   * mientras no haya ningún chip de estado seleccionado (filtroEstado null)
   * -- a propósito: es una suma "bajo demanda" para un estado puntual, no un
   * total general de todo lo listado.
   */
  private calcular_valorTotalListado(): number {
    if (this.filtroEstado === null) return 0;
    return this.pedidosFiltrados.reduce((acc, p) => {
      if (this.esTerminado(p)) return acc;
      return acc + Number(p.valorTotal ?? 0);
    }, 0);
  }

  // ── Helpers ────────────────────────────────────────────────
  private esEntregado(p: Pedido): boolean {
    return (p.nombreEstado ?? '').toLowerCase().includes('entrega');
  }
  private esCancelado(p: Pedido): boolean {
    return (p.nombreEstado ?? '').toLowerCase().includes('cancel');
  }
  esTerminado(p: Pedido): boolean {
    return (p.nombreEstado ?? '').toLowerCase().includes('terminad');
  }
  esTerminadoVencido(p: Pedido): boolean {
    return this.esTerminado(p) && this.diasRestantes(p.fechaEntrega) < -30;
  }
  private esNoRealizado(p: Pedido): boolean {
    return (p.nombreEstado ?? '').toLowerCase() === 'no realizado';
  }
  private parseFechaEntrega(fecha: string): Date {
    if (!fecha) return new Date(0);
    const [d, m, y] = fecha.split('/');
    return new Date(+y, +m - 1, +d);
  }

  diasRestantes(fechaEntrega: string): number {
    const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    const fe = this.parseFechaEntrega(fechaEntrega);
    return Math.ceil((fe.getTime() - hoy.getTime()) / 86400000);
  }

  estadoClase(p: Pedido): string {
    if (this.esEntregado(p)) return 'entregado';
    if (this.esCancelado(p)) return 'cancelado';
    if (this.esNoRealizado(p)) return 'no-realizado';
    const nombre = (p.nombreEstado ?? '').toLowerCase();
    if (nombre.includes('terminad')) return 'terminado';
    if (nombre.includes('asignad'))  return 'asignado';
    const dias = this.diasRestantes(p.fechaEntrega);
    if (dias < 0) return 'vencido';
    if (dias <= 7) return 'por-vencer';
    return 'pendiente';
  }

  saldoPedido(p: Pedido): number {
    return Number(p.valorTotal ?? 0) - Number(p.totalAbonado ?? 0);
  }

  formatCOP(valor: number): string {
    return FORMATO_COP.format(valor ?? 0);
  }
}

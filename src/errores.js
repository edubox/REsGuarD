export class ErrorHttp extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

export class FalloCopia extends Error {
  constructor(motivo, detalle) {
    super(`${motivo}: ${detalle}`);
    this.motivo = motivo;
    this.detalle = detalle;
  }
}

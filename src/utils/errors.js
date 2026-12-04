export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Request validation failed', details = [], code = 'VALIDATION_ERROR') {
    super(400, code, message, details);
  }
}
export class NotFoundError extends AppError {
  constructor(message = 'Not found', code = 'NOT_FOUND') {
    super(404, code, message);
  }
}
export class ConflictError extends AppError {
  constructor(message, code = 'CONFLICT') {
    super(409, code, message);
  }
}
export class BusinessRuleError extends AppError {
  constructor(message, code = 'BUSINESS_RULE_VIOLATION', details = []) {
    super(422, code, message, details);
  }
}
export class ComplexityError extends AppError {
  constructor(message = 'Cart is too complex to price exactly') {
    super(422, 'PRICING_COMPLEXITY_EXCEEDED', message);
  }
}
export class DependencyError extends AppError {
  constructor(message = 'A required dependency is unavailable', code = 'DEPENDENCY_UNAVAILABLE') {
    super(503, code, message);
  }
}

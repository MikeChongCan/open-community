import type { LegalModule } from "./types";

/**
 * Spanish legal text.
 * MACHINE-TRANSLATED DRAFT: translated from the English version, not reviewed by a lawyer or a native legal translator.
 * The page shows `draftNotice` above it. The operator's refund wording (BRAND_REFUND_POLICY_EN) is shown in English.
 */
export const es: LegalModule = (b) => {
  const product = b.name;
  const entity = b.legalEntityEn ?? "[Nombre de la empresa pendiente]";
  const email = b.supportEmail ?? "[Correo de contacto pendiente]";
  const site = b.domain ? ` (${b.domain})` : "";
  const { days, maxProgressPercent: pct } = b.refund;

  return {
    draftNotice: "Traducción automática pendiente de revisión legal. En caso de discrepancia, prevalece la versión en inglés.",
    terms: {
      title: "Términos del servicio",
      sections: [
        {
          heading: "1. Sobre estos términos",
          paragraphs: [
            `${product}${site} (el «Servicio») es prestado por ${entity} («nosotros»). Al registrarte, iniciar sesión o usar el Servicio, aceptas estos términos, nuestra Política de privacidad y nuestra Política de reembolso.`,
            "Cada comunidad está gestionada por sus administradores. Una comunidad puede tener sus propias normas, y debes cumplirlas mientras participes en ella.",
          ],
        },
        {
          heading: "2. Tu cuenta",
          paragraphs: [
            "Regístrate con una dirección de correo electrónico real que controles y mantén seguro tu método de inicio de sesión. Las acciones realizadas con tu cuenta se consideran tuyas.",
            "Si descubres que otra persona está usando tu cuenta, ponte en contacto con un administrador de la comunidad o con nosotros lo antes posible.",
          ],
        },
        {
          heading: "3. Tu contenido",
          paragraphs: [
            "Eres el titular de lo que publicas: publicaciones, comentarios, mensajes directos y lo que dices y muestras en las salas en directo. Para prestar el Servicio, nos autorizas a almacenar, mostrar y transmitir ese contenido dentro del Servicio.",
            "No publiques nada ilegal, que infrinja derechos de terceros, acosador, de odio, sexualmente explícito o spam, y no suplantes a otras personas. Los administradores de la comunidad y nosotros podemos eliminar el contenido que incumpla estas normas y restringir o suspender cuentas.",
          ],
        },
        {
          heading: "4. Salas en directo",
          paragraphs: [
            "En una sala en directo, tu vídeo y tu audio se envían en tiempo real a las demás personas de esa sala. Antes de subir al escenario o emitir en directo, asegúrate de que aceptas que otros miembros te vean y te oigan.",
            "No grabes ni compartas el vídeo o el audio de otras personas en una sala en directo sin su consentimiento.",
          ],
        },
        {
          heading: "5. Condiciones de compra",
          paragraphs: [
            "Unirse a la comunidad es gratis. Algunos cursos y grupos de acceso se venden por separado, mediante compra única o suscripción periódica. Un grupo de acceso da acceso a un conjunto de espacios y cursos cuyo contenido puede actualizarse o cambiar con el tiempo. Algunos grupos de acceso son gratuitos; puedes unirte a un grupo de acceso gratuito y salir de él en cualquier momento. El precio, el ciclo de facturación, la moneda y los impuestos son los que se muestran en la página de venta y en el proceso de pago. Stripe, nuestro proveedor de pagos, procesa los pagos.",
            "Compra única: cada compra única corresponde a un curso o a un grupo de acceso, que se desbloquea en tu cuenta en cuanto se completa el pago, sin renovación. Mientras el curso o el grupo de acceso no se retire, conservas el acceso a él, incluidas las actualizaciones que le hagamos más adelante, sin pagar nada más.",
            "Suscripciones: las suscripciones de pago se facturan de forma mensual o anual y se renuevan automáticamente al precio mostrado hasta que las canceles. Puedes cancelarlas en cualquier momento desde el portal de facturación en tu página de compras. Tras cancelar, tu acceso continúa hasta el final del período ya pagado. Si falla el pago de una renovación, tu acceso se mantiene durante un período de gracia (7 días por defecto) mientras Stripe vuelve a intentar el cobro; si el pago sigue sin realizarse al terminar ese período, tu acceso finaliza.",
            "Cursos retirados: si decidimos retirar un curso que se ha vendido, avisaremos por correo electrónico a sus estudiantes con al menos 30 días de antelación, y podrás seguir estudiando durante ese tiempo. Si un curso adquirido mediante compra única se retira dentro de los 12 meses siguientes a tu compra, puedes solicitar un reembolso completo; pasados 12 meses, solo avisamos con antelación, sin reembolso.",
            "Una compra o suscripción te da a ti, personalmente, el derecho a acceder al curso o al grupo de acceso. No transfieras, revendas ni compartas tu cuenta, y no grabes, descargues, copies ni distribuyas el contenido de pago. Si incumples estas normas, podemos retirarte el acceso sin reembolso.",
            "Los precios pueden cambiar. Un cambio no afecta a las compras únicas que ya hayas realizado ni al período ya pagado de una suscripción activa.",
            "Los reembolsos se rigen por nuestra Política de reembolso (la página /refund de este sitio).",
          ],
        },
        {
          heading: "6. Cambios en el Servicio y terminación",
          paragraphs: [
            "Las funciones pueden cambiar y los datos pueden perderse por fallos, así que guarda tu propia copia de todo lo importante.",
            "Puedes dejar de usar el Servicio en cualquier momento y eliminar tu cuenta en la app o en la web (Configuración). Eliminar tu cuenta también pone fin a tu acceso a los cursos que compraste. También cancela de inmediato tus suscripciones de pago; el período ya pagado no se reembolsa.",
          ],
        },
        {
          heading: "7. Limitación de responsabilidad",
          paragraphs: [
            "En la medida en que lo permita la ley, el Servicio se presta «tal cual». No somos responsables de las interacciones entre miembros, del contenido que publiquen los miembros ni de las pérdidas causadas por hechos ajenos a nuestro control razonable. Nada de lo dispuesto en estos términos limita los derechos que te reconoce la legislación de consumo.",
          ],
        },
        {
          heading: "8. Actualizaciones de estos términos",
          paragraphs: [
            "Podemos actualizar estos términos. Avisaremos en el Servicio antes de que entre en vigor un cambio importante. Si sigues usando el Servicio después de una actualización, aceptas los nuevos términos.",
          ],
        },
        {
          heading: "9. Contacto",
          paragraphs: [`Si tienes preguntas sobre estos términos, escribe a ${email}.`],
        },
      ],
    },
    privacy: {
      title: "Política de privacidad",
      sections: [
        {
          heading: "1. Información que recopilamos",
          paragraphs: [
            `Esta política explica cómo ${entity} trata tus datos personales al prestar ${product}.`,
            "Datos de la cuenta: tu dirección de correo electrónico, nombre, avatar, biografía y cualquier otro dato de perfil que añadas.",
            "Contenido que publicas: publicaciones, comentarios, mensajes directos, imágenes y archivos subidos, inscripciones a eventos y progreso en los cursos.",
            "Compras: los cursos que compras, el importe y la fecha del pago. El proveedor de pagos gestiona los datos de tu tarjeta; nunca vemos ni guardamos el número de tu tarjeta.",
            "Salas en directo: cuando activas la cámara o el micrófono, tu vídeo y tu audio se envían en tiempo real a las demás personas de la sala.",
            "Información del dispositivo: para enviarte notificaciones push, guardamos el token push de tu dispositivo.",
            "Registros: por seguridad y para resolver problemas, nuestros servidores guardan registros de acceso, como direcciones IP y horas de las solicitudes.",
          ],
        },
        {
          heading: "2. Cómo la usamos",
          paragraphs: [
            "Para prestar y mejorar el Servicio: mostrar tu perfil y tu contenido, desbloquear los cursos que compras, gestionar reembolsos, enviar códigos de inicio de sesión y correos de notificación, enviar recordatorios push y prevenir abusos.",
            "No vendemos tus datos personales ni los usamos con fines publicitarios.",
          ],
        },
        {
          heading: "3. Servicios de terceros",
          paragraphs: [
            "Para prestar el Servicio, compartimos los datos necesarios con estos tipos de proveedores: envío de correo electrónico, almacenamiento de archivos, notificaciones push (Apple, Google, Expo) y supervisión de errores.",
            "Si una comunidad activa un asistente de IA, lo que envíes al asistente se transmite a un proveedor de modelos de IA (por ejemplo, Anthropic) para generar una respuesta.",
            "Si compras contenido de pago, nuestro proveedor de pagos (Stripe) procesa el pago. No guardamos el número de tu tarjeta.",
          ],
        },
        {
          heading: "4. Quién puede ver tu información",
          paragraphs: [
            "Los miembros de una comunidad pueden ver tu perfil público y lo que publicas en esa comunidad. Solo las dos personas de una conversación por mensaje directo pueden verla.",
            "Los administradores de la comunidad pueden ver la lista de miembros y sus perfiles, y gestionan las denuncias por incumplimiento de las normas.",
          ],
        },
        {
          heading: "5. Conservación y eliminación",
          paragraphs: [
            "Conservamos tu información mientras exista tu cuenta. Puedes editar tu perfil y eliminar lo que hayas publicado en la app o en la web. Los registros de compra se conservan durante el tiempo que exija la ley.",
            `Puedes eliminar tu cuenta en la app o en la web (Configuración). Tus publicaciones, comentarios y mensajes se conservan, mostrados como de un miembro eliminado, y los registros de compra se conservan sin tu correo electrónico. Para exportar los datos de tu cuenta, escribe a ${email}.`,
          ],
        },
        {
          heading: "6. Seguridad",
          paragraphs: ["Enviamos los datos mediante conexiones cifradas y limitamos el acceso interno a ellos. Ningún sistema puede garantizar una seguridad absoluta."],
        },
        {
          heading: "7. Menores",
          paragraphs: ["El Servicio no está dirigido a menores de 14 años."],
        },
        {
          heading: "8. Actualizaciones de la política y contacto",
          paragraphs: [`Podemos actualizar esta política y avisaremos en el Servicio antes de un cambio importante. Si tienes alguna pregunta, escribe a ${email}.`],
        },
      ],
    },
    refund: {
      title: "Política de reembolso",
      sections: [
        {
          heading: "1. Ámbito de aplicación",
          paragraphs: [`Esta política se aplica a los cursos, grupos de acceso y suscripciones comprados por separado en ${product}; ${entity} gestiona los reembolsos. Unirse a la comunidad y a los grupos de acceso gratuitos es gratis, así que no hay nada que reembolsar.`],
        },
        {
          heading: "2. Cuándo puedes obtener un reembolso",
          paragraphs: [
            b.refundPolicyText.en ??
              `Compras únicas: en los ${days} días siguientes a la compra, si has completado menos del ${pct} % de las lecciones del curso, puedes solicitar un reembolso completo sin necesidad de dar ningún motivo.`,
            "También puedes solicitar un reembolso fuera de ese plazo si se te cobró dos veces, si un problema técnico por nuestra parte te impide acceder al curso o al grupo de acceso y no podemos solucionarlo en un plazo razonable, o si un curso adquirido mediante compra única se retira dentro de los 12 meses siguientes a tu compra (consulta las condiciones de compra en nuestros Términos del servicio).",
            `Suscripciones: cancelar una suscripción detiene las renovaciones futuras; el período ya pagado no se reembolsa, salvo cuando lo exija la ley o a nuestra discreción (escribe a ${email}). El acceso de una suscripción finaliza cuando termina la suscripción (al cancelarse o quedar impaga tras el período de gracia). Si un reembolso o una disputa de pago provoca la cancelación de la suscripción, el acceso finaliza en ese momento.`,
            "Si te retiramos el acceso por incumplir nuestros Términos del servicio (por ejemplo, por compartir tu cuenta o distribuir contenido de pago), no hay reembolso.",
          ],
        },
        {
          heading: "3. Cómo solicitarlo",
          paragraphs: [
            `Escribe a ${email} indicando la dirección de correo electrónico con la que compraste, el nombre del curso, grupo de acceso o suscripción y la fecha del pago (o adjunta tu recibo de Stripe). Respondemos en un plazo de 5 días hábiles.`,
          ],
        },
        {
          heading: "4. Cómo se pagan los reembolsos",
          paragraphs: [
            "Los reembolsos se devuelven al método de pago que usaste. El tiempo que tardan en llegar depende de tu banco o del emisor de tu tarjeta, normalmente entre 5 y 10 días hábiles.",
            "Una vez hecho el reembolso, el acceso que cubría ese pago termina. Tu progreso en los cursos se conserva en tu cuenta, pero ya no puedes ver el contenido de pago.",
          ],
        },
        {
          heading: "5. Otros",
          paragraphs: [
            "Esta política no afecta a los derechos que te reconoce la legislación de consumo. Podemos actualizar esta política; una actualización no afecta a las solicitudes de reembolso presentadas antes de ella.",
          ],
        },
      ],
    },
  };
};

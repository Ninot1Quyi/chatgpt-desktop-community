(() => {
  const strip = document.querySelector(".switcher");
  const canvas = strip.querySelector("canvas");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const buttons = [...strip.querySelectorAll("button")];
  const shapes = buttons.map(button => button.querySelector(".sculpture"));
  const { PI, sin, cos, hypot } = Math;
  const tau = PI * 2;
  const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x)*t);
  const unit = (x, y) => {
    const length = hypot(x, y) || 1;
    return [x/length, y/length];
  };

  // Sample a closed cubic path once, with the front face in the XY plane.
  function path(d, x, y, scale, count = 144) {
    const curve = document.createElementNS("http://www.w3.org/2000/svg", "path");
    curve.setAttribute("d", d);
    const length = curve.getTotalLength();
    return Array.from({ length: count }, (_, i) => {
      const point = curve.getPointAtLength(length*i/count);
      return [(point.x-x)*scale, (y-point.y)*scale];
    });
  }

  function rounded(points, radius) {
    return points.flatMap(([x,y], i) => {
      const towards = ([a,b]) => {
        const t = Math.min(.49, radius / hypot(a-x, b-y));
        return mix([x,y], [a,b], t);
      };
      const start = towards(points.at(i-1));
      const end = towards(points[(i+1)%points.length]);
      return Array.from({ length: 7 }, (_, j) => {
        const t = j/6;
        return mix(mix(start, [x,y], t), mix([x,y], end, t), t);
      });
    });
  }

  const area = ([x,y], [a,b], [c,d]) => (a-x)*(d-y) - (b-y)*(c-x);
  function triangulate(points) {
    const order = points.map((_, i) => i);
    const triangles = [];
    // Cut ears from a counterclockwise contour, including the concave marks.
    while (order.length > 2) {
      const ear = order.findIndex((b, i) => {
        const a = order.at(i-1);
        const c = order[(i+1)%order.length];
        const [p, q, r] = [points[a], points[b], points[c]];
        if (area(p,q,r) <= 0) return false;
        for (const j of order) {
          if (j === a || j === b || j === c) continue;
          const v = points[j];
          if (area(p,q,v) >= 0 && area(q,r,v) >= 0 && area(r,p,v) >= 0) return false;
        }
        triangles.push(a,b,c);
        return true;
      });
      if (ear < 0) break;
      order.splice(ear, 1);
    }
    return triangles;
  }

  // Extrude a face along a quarter-round bevel, a straight wall and a back rim.
  function solid(points, front, back, bevel, base, edge, spectrum = false) {
    const vertices = [];
    const indices = [];
    const count = points.length;
    if (points.reduce((sum, p, i) => sum + area([0,0], points.at(i-1), p), 0) < 0) points.reverse();
    const normals = points.map(([x,y], i) => {
      const [a,b] = points.at(i-1);
      const [c,d] = points[(i+1)%count];
      const left = unit(y-b, a-x);
      const right = unit(d-y, x-c);
      return unit(left[0]+right[0], left[1]+right[1]);
    });
    const ring = (z, angle) => {
      const start = vertices.length/6;
      points.forEach(([x,y], i) => {
        const [dx,dy] = normals[i];
        const nx = dx*sin(angle), ny = dy*sin(angle);
        vertices.push(x+bevel*nx, y+bevel*ny, z, nx, ny, cos(angle));
        if (start) {
          const a = start+i, b = start+(i+1)%count;
          indices.push(a-count, a, b, a-count, b, b-count);
        }
      });
    };
    for (let i = 0; i <= 6; i++) {
      const a = PI*i/12;
      ring(front-bevel*(1-cos(a)), a);
    }
    for (let i = 6; i <= 12; i++) {
      const a = PI*i/12;
      ring(back+bevel*(1+cos(a)), a);
    }
    const face = triangulate(points);
    indices.push(...face, ...face.map(i => i + vertices.length/6 - count));
    return { base, edge, spectrum, vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
  }

  function emblems() {
    const white = [[.82,.92,1.], [1.,1.,1.]];
    const cloud = path("M247 247C258 209 293 181 335 181C360 181 382 191 398 207C406 205 414 204 422 204C472 204 512 244 512 294C512 302 511 310 509 318C525 334 535 356 535 381C535 423 507 458 469 469C458 507 423 535 381 535C356 535 334 525 318 509C310 511 302 512 294 512C244 512 204 472 204 422C204 414 205 406 207 398C191 382 181 360 181 335C181 293 209 258 247 247Z", 358, 358, .00426, 176);
    const prompt = rounded([[-.45,.21],[-.31,.31],[-.096,0],[-.31,-.31],[-.45,-.21],[-.30,0]], .068);
    const line = rounded([[.035,-.28],[.425,-.28],[.425,-.14],[.035,-.14]], .075);

    // Each ray has its own angle, length and width, as in the Claude sunburst.
    const rays = [
      [.96,7.94,.36],[1.66,3.91,.70],[4.79,.87,.76],[9.63,1.43,.59],
      [13.25,2.55,.78],[15.08,6.59,.45],[15.18,9.09,.57],[13.27,12.34,.32],
      [10.87,13.65,.53],[7.12,15.12,.54],[3.33,14.63,.44],[1.43,12.04,.45],
    ];
    const star = rounded(rays.flatMap(([x,y,w]) => {
      const [dx,dy] = unit(x-8.1, 8.17-y);
      const radius = hypot(x-8.1, 8.17-y);
      const point = (r,s) => [(dx*r-dy*s)*.111, (dy*r+dx*s)*.111];
      return [point(1.65,.29), point(radius,w), point(radius,-w), point(1.65,-.29)];
    }), .05);
    const tile = rounded([[-.62,.62],[.62,.62],[.62,-.62],[-.62,-.62]], .295);
    const letter = rounded([
      [-.32,.31],[-.207,.31],[-.207,.034],[.09,.31],[.25,.31],[.012,.062],
      [.314,-.19],[.235,-.30],[-.089,-.045],[-.207,-.151],[-.207,-.31],[-.32,-.31],
    ], .012);
    const dot = Array.from({ length: 32 }, (_, i) => [.37+.069*cos(tau*i/32),.375+.069*sin(tau*i/32)]);
    const arch = path("M1 19C6 17 6 4 12 4S18 17 23 19C17 21 15 10 12 10S7 21 1 19Z", 12, 11.7, .074);
    return [
      { pose: [.21,-.31,-.065], parts: [
        solid(cloud, .11,-.14,.078, [.024,.24,.93], [.14,.81,1.]),
        solid(prompt, .165,.102,.015, ...white),
        solid(line, .165,.102,.015, ...white),
      ] },
      { pose: [-.17,.29,.018], parts: [
        solid(star, .095,-.09,.019, [.89,.245,.075], [1.,.61,.24]),
      ] },
      { pose: [.21,-.31,-.085], parts: [
        solid(tile, .115,-.14,.082, [.015,.025,.065], [.035,.255,.31]),
        solid(letter, .165,.11,.012, ...white),
        solid(dot, .172,.11,.017, [.035,.25,.96],[.19,.89,1.]),
      ] },
      { pose: [.19,.27,.045], parts: [
        solid(arch, .10,-.105,.042, [.13,.29,.97], [.71,.55,1.], true),
      ] },
    ];
  }

  const vertex = `
    attribute vec3 position;
    attribute vec3 normal;
    uniform vec3 angle;
    varying vec3 N;
    varying vec3 P;
    varying vec2 local;
    mat2 turn(float a) { return mat2(cos(a), sin(a), -sin(a), cos(a)); }
    vec3 pose(vec3 p) {
      p.yz = turn(angle.x) * p.yz;
      p.zx = turn(angle.y) * p.zx;
      p.xy = turn(angle.z) * p.xy;
      return p;
    }
    void main() {
      N = pose(normal);
      P = pose(position);
      local = position.xy;
      gl_Position = vec4(P.xy, -.52 * P.z, 1.0 - .17 * P.z);
    }`;
  const fragment = `
    precision highp float;
    varying vec3 P;
    varying vec3 N;
    varying vec2 local;
    uniform vec3 pigment;
    uniform vec3 edge;
    uniform float shine;
    uniform bool spectrum;
    float stripe(float x, float width, float feather) {
      return 1.0 - smoothstep(width, width + feather, abs(x));
    }
    void main() {
      vec3 view = normalize(vec3(-P.xy*.17, 1.0));
      vec3 n = normalize(N);
      if (dot(view,n) < 0.) n = -n;
      vec3 reflected = reflect(-view, n);
      float rim = pow(1.0 - clamp(dot(n,view),0.,1.), 3.);
      float light = .5 + .5 * dot(n, normalize(vec3(-.54,.8,.42)));
      float sweep = reflected.y + .35*reflected.x + P.y*.25;
      float side = reflected.x - .39*reflected.y - P.x*.33;
      float slope = local.y*.55 - local.x*.27;
      vec3 face = mix(pigment, edge, smoothstep(-.33, .68, slope)*.85);
      if (spectrum) {
        float u = local.x + local.y*.18;
        face = mix(vec3(.06,.68,1.), vec3(.155,.31,.99), smoothstep(-.8,-.07,u));
        face = mix(face, vec3(.61,.23,.94), smoothstep(-.14,.43,u));
        face = mix(face, vec3(1.,.24,.28), smoothstep(.25,.67,u));
      }
      vec3 color = face*(.53+.56*light+.16*P.z);
      float bevel = smoothstep(.02,.6,1.-n.z);
      float glint = stripe(sweep-.57,.012,.33)*.61 + stripe(side-.53,.008,.08)*.75
        + stripe(sweep+.80,.02,.12)*.53;
      color += vec3(.92,.975,1.)*(glint*bevel+.175*stripe(slope+.09*side-.32,.015,.185));
      color += vec3(.79,.91,1.)*.135*stripe(slope+.04*side+.29,.01,.115);
      color = mix(color, edge, rim*.5);
      color += vec3(.91,.97,1.)*(rim*rim*.83 + shine*stripe(P.x+.35*P.y,.04,.56)*.19);
      gl_FragColor = vec4(color, 1.);
    }`;

  function createRenderer() {
    const gl = canvas.getContext("webgl", { antialias: true, powerPreference: "low-power" });
    if (!gl) return null;
    const program = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.enable(gl.DEPTH_TEST);
    const attributes = ["position", "normal"].map(key => gl.getAttribLocation(program, key));
    for (const index of attributes) gl.enableVertexAttribArray(index);
    const uniform = name => gl.getUniformLocation(program, name);
    const angle = uniform("angle");
    const pigment = uniform("pigment");
    const edge = uniform("edge");
    const shine = uniform("shine");
    const spectrum = uniform("spectrum");
    function upload(target, data) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return buffer;
    }
    const models = emblems().map(({ pose, parts }) => ({
      pose,
      parts: parts.map(({ base, edge, spectrum, vertices, indices }) => ({
        base, edge, spectrum,
        vertices: upload(gl.ARRAY_BUFFER, vertices),
        indices: upload(gl.ELEMENT_ARRAY_BUFFER, indices),
        count: indices.length,
      })),
    }));

    return (states) => {
      const box = canvas.getBoundingClientRect();
      const scale = Math.min(Math.max(devicePixelRatio, 1.4), 2, 3200 / box.width);
      const width = Math.round(box.width * scale);
      const height = Math.round(box.height * scale);
      if (width !== canvas.width || height !== canvas.height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.SCISSOR_TEST);
      models.forEach((model, i) => {
        const bounds = buttons[i].getBoundingClientRect();
        const art = shapes[i].getBoundingClientRect();
        const state = states[i];
        // Fit the full bounding sphere inside the space left by the labels.
        const size = Math.round(Math.min(art.width, art.height) * scale * state.zoom);
        const left = (art.left - box.left + art.width/2) * scale;
        const top = (art.top - box.top + art.height/2) * scale;
        const inset = bounds.width * state.shutter / 2;
        gl.scissor(Math.round((bounds.left - box.left + inset)*scale),
          Math.round(height - (bounds.bottom - box.top)*scale),
          Math.round((bounds.width - 2*inset)*scale), Math.round(bounds.height*scale));
        gl.viewport(Math.round(left-size/2), Math.round(height-top-size/2), size, size);
        gl.uniform3f(angle, model.pose[0]+state.x, model.pose[1]+state.y, model.pose[2]+state.z);
        gl.uniform1f(shine, state.shine);
        for (const part of model.parts) {
          gl.uniform3fv(pigment, part.base);
          gl.uniform3fv(edge, part.edge);
          gl.uniform1i(spectrum, part.spectrum);
          gl.bindBuffer(gl.ARRAY_BUFFER, part.vertices);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.indices);
          attributes.forEach((index, j) => gl.vertexAttribPointer(index, 3, gl.FLOAT, false, 24, 12*j));
          gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_SHORT, 0);
        }
      });
      gl.disable(gl.SCISSOR_TEST);
    };
  }

  const states = buttons.map(() => ({ x: 0, y: 0, z: 0, zoom: 1, shine: 0, shutter: 0, clicked: -1000 }));
  let render;
  let frame = 0;
  let previous = 0;
  let activeUntil = 0;
  let visible = false;
  let hover = -1;
  let pointerX = 0;
  let pointerY = 0;
  let entrance = 0;
  function request(duration = 850) {
    activeUntil = Math.max(activeUntil, performance.now() + duration);
    if (render && visible && !motion.matches && !frame) frame = requestAnimationFrame(draw);
  }
  function draw(now) {
    frame = 0;
    if (motion.matches || !visible || !render) return;
    const blend = 1 - Math.exp(-Math.min(50, now - previous) / 115);
    previous = now;
    const elapsed = Math.max(0, now - entrance);
    const intro = Math.max(0, 1 - elapsed/1160) ** 3;
    states.forEach((state, i) => {
      const hot = i === hover;
      const selected = buttons[i].getAttribute("aria-pressed") === "true";
      const progress = Math.min(1, Math.max(0, (now - state.clicked)/620));
      const pulse = sin(progress*PI) * (1-progress);
      state.x += ((hot ? -pointerY*.24 : 0) - state.x) * blend;
      state.y += ((hot ? pointerX*.32 : 0) - state.y) * blend;
      state.z += ((selected ? .04 : 0) + (i === 1 ? -1 : 1)*(.25*pulse + .45*intro) - state.z) * blend;
      state.zoom += ((hot ? 1.035 : selected ? 1 : .92) - state.zoom) * blend;
      state.shine += ((hot ? .55 : 0) + pulse*2 - state.shine) * blend;
      const clip = elapsed < 1100 ? getComputedStyle(buttons[i]).clipPath : "none";
      state.shutter = Number(clip.match(/ ([.\d]+)%/)?.[1] || 0) / 50;
    });
    render(states);
    if (!strip.classList.contains("live")) strip.classList.add("live");
    if (now < activeUntil) frame = requestAnimationFrame(draw);
  }

  function start() {
    if (motion.matches || !visible) return;
    if (!render) {
      render = createRenderer();
      if (!render) return;
      entrance = performance.now();
      states.forEach((state, i) => { state.z = i === 1 ? -.62 : .44; });
    }
    request(1100);
  }

  if (!window.IntersectionObserver || !window.ResizeObserver) return;
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) start();
  }).observe(strip);
  const resize = new ResizeObserver(() => request());
  resize.observe(strip);
  for (const shape of shapes) resize.observe(shape);
  motion.addEventListener("change", () => {
    strip.classList.toggle("live", !motion.matches && !!render);
    start();
  });
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    render = null;
    strip.classList.remove("live");
  });
  canvas.addEventListener("webglcontextrestored", start);
  for (const [index, button] of buttons.entries()) {
    button.addEventListener("pointermove", event => {
      if (event.pointerType === "touch") return;
      const rect = button.getBoundingClientRect();
      pointerX = (event.clientX-rect.left)/rect.width*2-1;
      pointerY = (event.clientY-rect.top)/rect.height*2-1;
      hover = index;
      request();
    });
    button.addEventListener("pointerleave", () => {
      hover = -1;
      request();
    });
    button.addEventListener("focus", () => request());
    button.addEventListener("blur", () => request());
    button.addEventListener("click", () => {
      states[index].clicked = performance.now();
      request();
    });
  }
})();

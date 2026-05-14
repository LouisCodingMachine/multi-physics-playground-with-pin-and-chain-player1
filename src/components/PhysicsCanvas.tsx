import React, { useEffect, useRef, useState } from 'react';
import Matter, { Engine } from 'matter-js';
import { Circle, ChevronLeft, ChevronRight, Eraser, Hand, Pen, Pin, RefreshCw, X } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { levelFactories } from './levels';
import { LEVEL11_HINGE_Y } from './levels/level11';
import { levelTitles } from './levels/levelInfo';
import { map_constraints } from './levels/map_constraints';
declare module 'matter-js' {
    interface Body {
        eraserEmitted?: boolean;
    }
}
declare module 'matter-js' {
    interface IConstraintDefinition {
        collideConnected?: boolean;
    }
}
type PlayerId = 'player1' | 'player2';
type Tool = 'pen' | 'eraser' | 'pin' | 'chain' | 'push';
const TOTAL_LEVELS = 26;
const CANVAS_WIDTH = 800;
const CANVAS_HEIGHT = 600;
const DEFAULT_COLLISION_CATEGORY = 0x0001;
const PIN_COLLISION_CATEGORY = 0x0002;
const PIN_COLLISION_MASK = 0xFFFD;
const CURSOR_LIFETIME = 2000;
const PUSH_COOLDOWN_SECONDS = 5;
const MOUSE_MOVE_EMIT_INTERVAL_MS = 33;
const PLAYER_COLORS: Record<PlayerId, string> = {
    player1: 'blue',
    player2: 'red',
};

// player2용 파일로 쓸 때는 이 값만 'player2'로 바꾸세요.
const DEFAULT_PLAYER_ID: PlayerId = 'player1';
interface PhysicsCanvasProps {
    playerId?: PlayerId;
    isPlayerOne?: boolean;
}
const getInitialPlayerId = (isPlayerOne?: boolean): PlayerId => {
    if (typeof isPlayerOne === 'boolean') {
        return isPlayerOne ? 'player1' : 'player2';
    }
    return DEFAULT_PLAYER_ID;
};
const PhysicsCanvas: React.FC<PhysicsCanvasProps> = ({ playerId, isPlayerOne }) => {
    // ---------------------------------------------------------------------------
    // State / refs
    // ---------------------------------------------------------------------------
    const [popupMessage, setPopupMessage] = useState<string | null>(null);
    const p1 = playerId ?? getInitialPlayerId(isPlayerOne);
    const p2: PlayerId = p1 === 'player1' ? 'player2' : 'player1';
    const [hingePosIndex, setHingePosIndex] = useState<0 | 1 | 2>(1);
    const hingeOrder: ('top' | 'middle' | 'bottom')[] = ['top', 'middle', 'bottom'];
    const socket = useSocket();
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const engineRef = useRef(Matter.Engine.create({
        gravity: { x: 0, y: 1, scale: 0.001 },
    }));
    const renderRef = useRef<Matter.Render | null>();
    const runnerRef = useRef<Matter.Runner | null>(null);
    const [tool, setTool] = useState<Tool>('pen');
    const [isDrawing, setIsDrawing] = useState(false);
    const [drawPoints, setDrawPoints] = useState<Matter.Vector[]>([]);
    const [currentLevel, setCurrentLevel] = useState(1);
    const currentLevelRef = useRef<number>(1);
    const [resetTrigger, setResetTrigger] = useState(false);
    const [gameEnded, setGameEnded] = useState(false);
    const [currentTurn, setCurrentTurn] = useState<string>(p2);
    const [pushLock] = useState(false);
    const [drawLock] = useState(false);
    const [completedLevels, setCompletedLevels] = useState<number[]>([]);
    const chainEmittedRef = useRef<boolean>(false);
    const [cursors, setCursors] = useState<{
        playerId: string;
        x: number;
        y: number;
        timestamp: number;
    }[]>([]);
    const initialBallPositionRef = useRef({ x: 0, y: 0 });
    const initialObstaclesRef = useRef<{
        body: Matter.Body;
        position: Matter.Vector;
        angle: number;
    }[]>([]);
    const [pushTimer, setPushTimer] = useState<number>(0);
    const isToolForbidden = (tool: Tool, level: number) => {
        if ((tool === 'pen' || tool === 'eraser') && [4, 5, 6, 12].includes(level))
            return true;
        if (tool === 'pin' && [4, 5, 6, 7, 8, 9, 11].includes(level))
            return true;
        if (tool === 'push' && [7, 8, 9, 10, 11].includes(level))
            return true;
        return false;
    };
    const mapObjects = ['ground', 'tower1', 'tower2', 'tower3', 'tower4', 'tower5', 'base', 'pedestal', 'top_bar', 'vertical_bar', 'red_box', 'left_up_green_platform', 'left_down_green_platform', 'right_up_green_platform', 'right_down_green_platform', 'left_red_wall', 'right_red_wall', 'bottom_red_wall', 'red_platform', 'green_ramp', 'central_obstacle', 'wall_bottom', 'wall_top', 'wall_left', 'wall_right', 'horizontal_platform', 'frame_top', 'frame_left', 'frame_right', 'horizontal_down_platform', 'pillar1', 'pillar2', 'pillar3', 'rounded_slope', 'horizontal_down_platform', 'horizontal_up_platform', 'nail4_0', 'nail4_1', 'nail4_2', 'nail8_0', 'horizontalPlatformForBall', 'horizontalPlatform', 'slope', 'horizontalPlatformForStar', 'cloud', 'scoop', 'obstacle', 'floor', 'Ishape', 'upperrectangle', 't_shape', 'nail7_0', 'nail7_1'];
    const staticObjects = ['wall', 'ball', 'balloon', 'lever'].concat(mapObjects);
    const ballRef = useRef<Matter.Body | null>(null);
    const cursorCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const [selectedPins, setSelectedPins] = useState<Matter.Body[]>([]);
    const [, setNails] = useState<Matter.Body[]>([]);
    const nailsRef = useRef<Matter.Body[]>([]);
    const [fulcrumIndex, setFulcrumIndex] = useState(0);
    const lastMouseEmitRef = useRef(0);
    useEffect(() => {
        socket.on('changeFulcrum', (data: {
            level: number;
            fulcrumIndex: number;
        }) => {
            if (data.level === currentLevel) {
                setFulcrumIndex(data.fulcrumIndex);
                setResetTrigger(t => !t);
                showPopup('지렛대 중심을 이동했습니다');
            }
        });
        return () => {
            socket.off('changeFulcrum');
        };
    }, [currentLevel, socket]);
    const moveFulcrum = (dir: "left" | "right") => {
        const candidateLength = 5;
        const nextIndex = dir === "left"
            ? (fulcrumIndex - 1 + candidateLength) % candidateLength
            : (fulcrumIndex + 1) % candidateLength;

        setFulcrumIndex(nextIndex);
        setResetTrigger(t => !t);
        socket.emit('changeFulcrum', {
            level: currentLevel,
            fulcrumIndex: nextIndex,
            playerId: p1,
            dir,
        });
        showPopup(`${dir === "left" ? '지렛대 중심이 왼쪽으로 이동했습니다' : '지렛대 중심이 오른쪽으로 이동했습니다'}`);
    };
    const addNail = (nail: Matter.Body) => {
        const exists = nailsRef.current.some(existingNail => existingNail.label === nail.label);
        if (!exists) {
            nailsRef.current = [...nailsRef.current, nail];
            setNails(nailsRef.current);
        }
    };
    const removeNail = (nail: Matter.Body) => {
        nailsRef.current = nailsRef.current.filter((n) => n !== nail);
        setNails(nailsRef.current);
    };
    const resetNails = () => {
        nailsRef.current = [];
        setNails([]);
    };

    useEffect(() => {
        currentLevelRef.current = currentLevel;
    }, [currentLevel]);
    // ---------------------------------------------------------------------------
    // Socket events
    // ---------------------------------------------------------------------------
    useEffect(() => {
        if (gameEnded) {
            socket.emit('completeLevel', {
                completedLevel: currentLevel,
                playerId: p1,
            });
        }
    }, [gameEnded, currentLevel, p1, socket]);
    useEffect(() => {
        const handlePush = (data: {
            force: {
                x: number;
                y: number;
            };
            playerId: string;
        }) => {
            if (!ballRef.current || pushLock)
                return;
            Matter.Body.applyForce(ballRef.current, ballRef.current.position, data.force);
            setPushTimer(PUSH_COOLDOWN_SECONDS);
        };
        socket.on('push', handlePush);
        return () => {
            socket.off('push', handlePush);
        };
    }, [socket, pushLock]);
    useEffect(() => {
        const handler = (data: {
            level: number;
            hingePosIndex: 0 | 1 | 2;
            playerId: string;
        }) => {
            if (data.level !== currentLevelRef.current)
                return;
            setHingePosIndex(data.hingePosIndex);
            setResetTrigger(t => !t);
        };
        socket.on('changeHingePosition', handler);
        return () => {
            socket.off('changeHingePosition', handler);
        };
    }, [socket]);
    useEffect(() => {
        socket.on('completedLevelsResponse', (data: {
            levels: number[];
        }) => {
            setCompletedLevels(data.levels);
        });
        socket.on('completedLevelsUpdated', (data: {
            levels: number[];
        }) => {
            setCompletedLevels(data.levels);
        });
        socket.emit('getCompletedLevels');
        return () => {
            socket.off('completedLevelsResponse');
            socket.off('completedLevelsUpdated');
        };
    }, [socket]);
    function collectConnectedBodies(startBody: Matter.Body, world: Matter.World) {
        const seenBodies = new Set<Matter.Body>();
        const queue: Matter.Body[] = [startBody];
        while (queue.length) {
            const body = queue.shift()!;
            if (seenBodies.has(body))
                continue;
            seenBodies.add(body);
            const constraints = Matter.Composite.allConstraints(world)
                .filter(ct => ct.bodyA === body || ct.bodyB === body);
            for (const ct of constraints) {
                const other = ct.bodyA === body ? ct.bodyB : ct.bodyA;
                if (other && !seenBodies.has(other)) {
                    queue.push(other);
                }
            }
        }
        return Array.from(seenBodies);
    }
    function propagateCategory(category: number, bodies: Matter.Body[]) {
        bodies.forEach(b => {
            b.collisionFilter.category = category;
        });
    }
    useEffect(() => {
        const handleCreateChain = (data: {
            playerId: string;
            customId: string;
            pinAId: string;
            pinBId: string;
            stiffness: number;
            damping: number;
            length: number;
            currentLevel: number;
        }) => {
            const pinA = Matter.Composite.allBodies(engineRef.current.world)
                .find(b => b.label === data.pinAId);
            const pinB = Matter.Composite.allBodies(engineRef.current.world)
                .find(b => b.label === data.pinBId);
            if (!pinA || !pinB) {
                console.warn('Could not find pinA or pinB in local world:', data.pinAId, data.pinBId);
                return;
            }
            const chain = Matter.Constraint.create({
                bodyA: pinA,
                bodyB: pinB,
                stiffness: Math.min(1, Math.max(0, data.stiffness ?? 1)),
                damping: Math.max(0, data.damping ?? 0),
                length: data.length,
                render: {
                    visible: true,
                    lineWidth: 4,
                    strokeStyle: '#8B0000',
                },
                collideConnected: false,
                label: data.customId,
            });
            const NO_COLLISION_GROUP = -Math.abs(Date.now());
            pinA.collisionFilter.group = NO_COLLISION_GROUP;
            pinB.collisionFilter.group = NO_COLLISION_GROUP;
            const parentA = (pinA as any).parentBody as Matter.Body | undefined;
            const parentB = (pinB as any).parentBody as Matter.Body | undefined;
            if (parentA)
                parentA.collisionFilter.group = NO_COLLISION_GROUP;
            if (parentB)
                parentB.collisionFilter.group = NO_COLLISION_GROUP;
            Matter.World.add(engineRef.current.world, chain);
        };
        socket.on('createChain', handleCreateChain);
        return () => {
            socket.off('createChain', handleCreateChain);
        };
    }, [socket]);
    useEffect(() => {
        const handleUpdateTurn = (data: { currentTurn: string }) => {
            setCurrentTurn(data.currentTurn);
        };
        socket.emit('getTurn');
        socket.on('updateTurn', handleUpdateTurn);
        return () => {
            socket.off('updateTurn', handleUpdateTurn);
        };
    }, [socket]);
    useEffect(() => {
        const handleMouseMoveEvent = (data: { x: number; y: number; playerId: string }) => {
            if (data.playerId !== p2)
                return;
            const timestamp = Date.now();
            setCursors(prevCursors => {
                const now = Date.now();
                const filteredCursors = prevCursors.filter(cursor => now - cursor.timestamp < CURSOR_LIFETIME);
                const updatedCursors = filteredCursors.filter(cursor => cursor.playerId !== data.playerId);
                return [...updatedCursors, { ...data, timestamp }];
            });
        };
        socket.on('mouseMove', handleMouseMoveEvent);
        return () => {
            socket.off('mouseMove', handleMouseMoveEvent);
        };
    }, [socket, p2]);
    useEffect(() => {
        const handleDrawShape = (data: {
            playerId: string;
            customId: string;
            currentLevel: number;
            collisionCategory?: number;
            groupNumber?: number;
            centerX?: number;
            centerY?: number;
            points?: Matter.Vector[];
            density?: number;
        }) => {
            if (data.playerId === p1 || data.currentLevel !== currentLevelRef.current)
                return;

            const category = data.collisionCategory ?? DEFAULT_COLLISION_CATEGORY;
            const group = data.groupNumber ?? 0;
            const mask = category === DEFAULT_COLLISION_CATEGORY ? 0xFFFF : (0xFFFF & ~category);

            if ((data.currentLevel === 8 || data.currentLevel === 9 || data.currentLevel === 20) && data.centerX != null && data.centerY != null) {
                const square = Matter.Bodies.rectangle(data.centerX, data.centerY, 80, 80, {
                    density: data.currentLevel === 20 ? 1 : data.density ?? 0.001,
                    render: {
                        fillStyle: 'rgba(0,0,0,0)',
                        strokeStyle: '#1d4ed8',
                        lineWidth: 1,
                    },
                    collisionFilter: { group, category, mask },
                    label: data.customId,
                });
                Matter.World.add(engineRef.current.world, square);
                return;
            }

            if (!data.points || data.points.length < 3)
                return;

            const result = createPhysicsBody(data.points, false, category, group, data.customId) as {
                body: Matter.Body;
                nailsInShape: Matter.Body[];
            } | null;
            if (!result?.body)
                return;

            Matter.World.add(engineRef.current.world, result.body);
            result.nailsInShape.forEach(nail => {
                const ct = Matter.Constraint.create({
                    bodyA: result.body,
                    pointA: { x: nail.position.x - result.body.position.x, y: nail.position.y - result.body.position.y },
                    bodyB: nail,
                    pointB: { x: 0, y: 0 },
                    stiffness: 1,
                    length: 0,
                    render: { visible: false },
                    collideConnected: false,
                });
                Matter.World.add(engineRef.current.world, ct);
            });
        };
        socket.on('drawShape', handleDrawShape);
        return () => {
            socket.off('drawShape', handleDrawShape);
        };
    }, [socket, p1]);
    useEffect(() => {
        const handleDrawPin = (data: {
            customId: string;
            centerX: number;
            centerY: number;
            radius: number;
            category: number;
            groupNumber: number;
            playerId: string;
            currentLevel: number;
        }) => {
            const mousePosition = { x: data.centerX, y: data.centerY };
            const bodies = Matter.Composite.allBodies(engineRef.current.world);
            const targetBody = bodies.find(body => Matter.Bounds.contains(body.bounds, mousePosition));
            if (!targetBody) {
                return;
            }
            if (targetBody.label.includes("reject_pin")) {
                return;
            }
            if (currentLevelRef.current === 12 && targetBody.label === 'Tshape') {
                data.radius = 10;
                data.centerX = targetBody.position.x;
            }
            let nail = Matter.Bodies.circle(data.centerX, data.centerY, data.radius, {
                isStatic: targetBody.isStatic,
                collisionFilter: {
                    group: data.groupNumber,
                    category: PIN_COLLISION_CATEGORY,
                    mask: PIN_COLLISION_MASK,
                },
                render: {
                    fillStyle: 'rgba(0,0,0,0.0)',
                    strokeStyle: '#fbbf24',
                    lineWidth: 3,
                },
                label: data.customId,
                mass: 30,
            });
            (nail as any).parentBody = targetBody;
            targetBody.collisionFilter.category = PIN_COLLISION_CATEGORY;
            targetBody.collisionFilter.mask = PIN_COLLISION_MASK;
            if (currentLevelRef.current === 12 && targetBody.label === 'Tshape') {
                const world = engineRef.current.world;
                const previousNails = Matter.Composite.allBodies(world).filter(body => body.label.includes('_Tshape'));
                previousNails.forEach(previousNail => {
                    Matter.Composite.allConstraints(world)
                        .filter(ct => ct.bodyA === previousNail || ct.bodyB === previousNail)
                        .forEach(ct => Matter.Composite.remove(world, ct));
                    Matter.Composite.remove(world, previousNail);
                    removeNail(previousNail);
                });
                Matter.Composite.allConstraints(world)
                    .filter(ct => ct.label === 'constraint_Tshape')
                    .forEach(ct => Matter.Composite.remove(world, ct));

                nail.label += '_Tshape';
                nail.isStatic = true;
                Matter.Composite.add(world, nail);

                const Tshape = Matter.Composite.allBodies(world).find(body => body.label === 'Tshape');
                if (Tshape) {
                    const pivot = Matter.Constraint.create({
                        bodyA: Tshape,
                        pointA: { x: nail.position.x - Tshape.position.x, y: nail.position.y - Tshape.position.y },
                        bodyB: nail,
                        pointB: { x: 0, y: 0 },
                        length: 0,
                        stiffness: 1,
                        render: { visible: true },
                        label: 'constraint_Tshape',
                    });
                    Matter.Composite.add(world, pivot);
                }
                addNail(nail);
            }
            else {
                Matter.Composite.add(engineRef.current.world, nail);
                addNail(nail);
                const constraint = Matter.Constraint.create({
                    bodyA: targetBody,
                    pointA: {
                        x: data.centerX - targetBody.position.x,
                        y: data.centerY - targetBody.position.y,
                    },
                    bodyB: nail,
                    pointB: { x: 0, y: 0 },
                    length: 0,
                    stiffness: 1,
                    render: { visible: true },
                    collideConnected: false,
                });
                Matter.Composite.add(engineRef.current.world, constraint);
                const allConnected = new Set<Matter.Body>();
                const world = engineRef.current.world;
                collectConnectedBodies(nail, world)
                    .forEach(b => allConnected.add(b));
                collectConnectedBodies(targetBody, world)
                    .forEach(b => allConnected.add(b));
                const commonCat = targetBody.collisionFilter.category ?? 0x0001;
                propagateCategory(commonCat, Array.from(allConnected));
            }
        };
        socket.on('drawPin', handleDrawPin);
        return () => {
            socket.off('drawPin', handleDrawPin);
        };
    }, [socket]);
    useEffect(() => {
        const handleResetLevel = (data: { level: number }) => {
            resetNails();
            setGameEnded(false);
            setCurrentLevel(data.level);
            currentLevelRef.current = data.level;
            setResetTrigger(prev => !prev);
        };
        socket.on('resetLevel', handleResetLevel);
        return () => {
            socket.off('resetLevel', handleResetLevel);
        };
    }, [socket]);
    useEffect(() => {
        const handleErase = (data: {
            customId: string;
            playerId: string;
        }) => {
            const world = engineRef.current.world;
            const allBodies = Matter.Composite.allBodies(world);
            const target = allBodies.find(b => b.label === data.customId);
            if (!target)
                return;
            if (target.label.startsWith('nail_')) {
                Matter.Composite.allConstraints(world)
                    .filter(ct => ct.bodyA === target || ct.bodyB === target)
                    .forEach(ct => Matter.World.remove(world, ct));
                Matter.World.remove(world, target);
                removeNail(target);
                return;
            }
            if (data.customId.startsWith('chain_')) {
                Matter.Composite.allConstraints(world)
                    .filter(ct => ct.label === data.customId)
                    .forEach(ct => Matter.World.remove(world, ct));
                return;
            }
            if (target.isStatic || staticObjects.includes(target.label)) {
                return;
            }
            Matter.Composite.allConstraints(world)
                .filter(ct => ct.bodyA === target || ct.bodyB === target)
                .forEach(ct => Matter.World.remove(world, ct));
            Matter.World.remove(world, target);
        };
        socket.on('erase', handleErase);
        return () => {
            socket.off('erase', handleErase);
        };
    }, [socket]);
    useEffect(() => {
        if (pushTimer > 0) {
            const id = setTimeout(() => setPushTimer(pushTimer - 1), 1000);
            return () => clearTimeout(id);
        }
    }, [pushTimer]);
    useEffect(() => {
        const id = window.setInterval(() => {
            const now = Date.now();
            setCursors(prev => prev.filter(cursor => now - cursor.timestamp < CURSOR_LIFETIME));
        }, 250);
        return () => window.clearInterval(id);
    }, []);
    useEffect(() => {
        socket.on('changeTool', (data: {
            tool: Tool;
            playerId: string;
        }) => {
            setTool(data.tool);
        });
        return () => {
            socket.off('changeTool');
        };
    }, []);
    useEffect(() => {
        socket.on('changeLevel', (data: {
            level: number;
            direction: string;
            playerId: string;
        }) => {
            resetNails();
            setCurrentLevel(data.level);
            currentLevelRef.current = data.level;
            setGameEnded(false);
        });
        return () => {
            socket.off('changeLevel');
        };
    }, []);
    useEffect(() => {
        const canvas = cursorCanvasRef.current;
        if (!canvas)
            return;
        const ctx = canvas.getContext('2d');
        if (!ctx)
            return;
        let animationFrameId: number | null = null;
        const draw = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            if (cursors.length > 0) {
                cursors.forEach(({ x, y, playerId }) => {
                    ctx.beginPath();
                    ctx.arc(x, y, 5, 0, Math.PI * 2);
                    ctx.fillStyle = PLAYER_COLORS[playerId as PlayerId] ?? 'gray';
                    ctx.fill();
                });
                animationFrameId = requestAnimationFrame(draw);
            }
            else {
                cancelAnimationFrame(animationFrameId!);
                animationFrameId = null;
            }
        };
        if (cursors.length > 0) {
            draw();
        }
        return () => {
            if (animationFrameId !== null) {
                cancelAnimationFrame(animationFrameId);
            }
        };
    }, [cursors]);
    useEffect(() => {
        if (!canvasRef.current)
            return;
        if (renderRef.current) {
            Matter.Render.stop(renderRef.current);
            renderRef.current = null;
        }
        const bgColor = (currentLevel === 17 || currentLevel === 18) ? '#1e293b' : '#f8f4e3';
        const render = Matter.Render.create({
            canvas: canvasRef.current,
            engine: engineRef.current,
            options: { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, wireframes: false, background: bgColor },
        });
        renderRef.current = render;
        engineRef.current.world.gravity.y = (currentLevel === 11) ? 0.7 : currentLevel == 4 ? 1 : 0.3;
        if (currentLevelRef.current === 5 || currentLevelRef.current === 6) {
            engineRef.current.world.gravity.y = 1;
        }
        Matter.Render.run(render);
        if (runnerRef.current) {
            Matter.Runner.stop(runnerRef.current);
            runnerRef.current = null;
        }
        const runner = Matter.Runner.create({ delta: 1000 / 60, isFixed: true });
        Matter.Runner.run(runner, engineRef.current);
        runnerRef.current = runner;
        const world = engineRef.current.world;
        Matter.World.clear(world, false);
        const factory = levelFactories[currentLevel];
        if (factory) {
            let bodies;
            if (currentLevel === 9 || currentLevel === 10) {
                bodies = factory(world, fulcrumIndex);
            }
            else {
                bodies = factory(world);
            }
            initialObstaclesRef.current = bodies
                .filter(b => b.label === 'obstacle')
                .map(b => ({
                body: b,
                position: { x: b.position.x, y: b.position.y },
                angle: b.angle,
            }));
            bodies.forEach(body => {
                if (body.label.startsWith('nail'))
                    addNail(body);
                if (body.label === 'ball') {
                    ballRef.current = body;
                    initialBallPositionRef.current = { x: body.position.x, y: body.position.y };
                }
            });
            if (currentLevel === 11) {
                const hinge = Matter.Composite.allBodies(world).find(b => b.label === 'hingeBox');
                const nail = Matter.Composite.allBodies(world).find(b => b.label === 'nail');
                if (hinge && nail) {
                    const key = hingeOrder[hingePosIndex];
                    const newY = LEVEL11_HINGE_Y[key];
                    Matter.Body.setPosition(hinge, { x: hinge.position.x, y: newY });
                    Matter.Body.setPosition(nail, { x: nail.position.x, y: newY });
                }
            }
        }
        const resetBallAndObstacles = () => {
            if (ballRef.current) {
                Matter.Body.setPosition(ballRef.current, initialBallPositionRef.current);
                Matter.Body.setVelocity(ballRef.current, { x: 0, y: 0 });
                Matter.Body.setAngularVelocity(ballRef.current, 0);
            }
            initialObstaclesRef.current.forEach(({ body, position, angle }) => {
                Matter.Body.setPosition(body, position);
                Matter.Body.setVelocity(body, { x: 0, y: 0 });
                Matter.Body.setAngularVelocity(body, 0);
                Matter.Body.setAngle(body, angle);
            });
        };
        const handleCollisionStart = (event: Matter.IEventCollision<Engine>) => {
            event.pairs.forEach(pair => {
                const a = pair.bodyA.label;
                const b = pair.bodyB.label;
                if ((a === 'ball' && b === 'balloon')) {
                    setGameEnded(true);
                }
                else if ((a === 'ball' && b === 'obstacle')) {
                }
            });
        };
        const handleAfterUpdate = () => {
            const world = engineRef.current.world;
            const canvasHeight = canvasRef.current!.height;
            const threshold = 40;
            if (currentLevelRef.current === 11 && ballRef.current) {
            }
            if ([8, 9, 10].includes(currentLevelRef.current)) {
                Matter.Composite.allBodies(world).forEach(body => {
                    if (body.label.startsWith('square_') && body.position.y > canvasHeight - threshold) {
                        Matter.World.remove(world, body);
                    }
                });
            }
            const allBodies = Matter.Composite.allBodies(world);
            const wallBottom = allBodies.find(b => b.label === 'wall_bottom');
            if (!wallBottom)
                return;

            const notDrawBodies = allBodies.filter(b => b.label.includes('not_draw'));
            const protectedLabels = staticObjects;
            allBodies.forEach(body => {
                if (body.isStatic || protectedLabels.includes(body.label))
                    return;

                const touchingBottom = Matter.SAT.collides(body, wallBottom)?.collided;
                const isOnNail = nailsRef.current.some(nail => Matter.Bounds.overlaps(body.bounds, nail.bounds));
                const touchingNotDraw = !isOnNail && notDrawBodies.some(notDrawBody => Matter.SAT.collides(body, notDrawBody)?.collided);

                if (touchingBottom || touchingNotDraw) {
                    body.render.opacity = Math.max(0, (body.render.opacity ?? 1) - 0.01);
                    if (body.render.opacity <= 0 && !body.eraserEmitted) {
                        body.eraserEmitted = true;
                        socket.emit('erase', {
                            customId: body.label,
                            playerId: p1,
                            currentLevel: currentLevelRef.current,
                            isFall: true,
                        });
                    }
                }
            });
        };
        Matter.Events.on(engineRef.current, 'collisionStart', handleCollisionStart);
        Matter.Events.on(engineRef.current, 'afterUpdate', handleAfterUpdate);
        return () => {
            Matter.Events.off(engineRef.current, 'collisionStart', handleCollisionStart);
            Matter.Events.off(engineRef.current, 'afterUpdate', handleAfterUpdate);
            if (runnerRef.current) {
                Matter.Runner.stop(runnerRef.current);
                runnerRef.current = null;
            }
            if (renderRef.current) {
                Matter.Render.stop(renderRef.current);
                renderRef.current = null;
            }
            Matter.World.clear(world, false);
            Matter.Engine.clear(engineRef.current);
        };
    }, [currentLevel, resetTrigger, hingePosIndex]);
    useEffect(() => {
        const allowed: Tool[] = [];
        if (![4, 5, 6, 12].includes(currentLevel)) {
            allowed.push('pen', 'eraser');
        }
        if (![4, 5, 6, 7, 8, 9, 11].includes(currentLevel)) {
            allowed.push('pin');
        }
        if (![7, 8, 9, 10].includes(currentLevel)) {
            allowed.push('chain', 'push');
        }
        if (!allowed.includes(tool)) {
            setTool(allowed[0]!);
        }
    }, [currentLevel]);
    // ---------------------------------------------------------------------------
    // Matter helpers
    // ---------------------------------------------------------------------------
    const distancePointToLineSegment = (point: {
        x: number;
        y: number;
    }, segA: {
        x: number;
        y: number;
    }, segB: {
        x: number;
        y: number;
    }): number => {
        const { x: x0, y: y0 } = point;
        const { x: x1, y: y1 } = segA;
        const { x: x2, y: y2 } = segB;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const segLenSq = dx * dx + dy * dy;
        if (segLenSq === 0)
            return Math.hypot(x0 - x1, y0 - y1);
        let t = ((x0 - x1) * dx + (y0 - y1) * dy) / segLenSq;
        t = Math.max(0, Math.min(1, t));
        const cx = x1 + t * dx;
        const cy = y1 + t * dy;
        return Math.hypot(x0 - cx, y0 - cy);
    };
    const getConstraintEndpoint = (constraint: Matter.Constraint, which: "A" | "B"): {
        x: number;
        y: number;
    } | null => {
        const body = which === "A" ? constraint.bodyA : constraint.bodyB;
        const pt = which === "A" ? constraint.pointA : constraint.pointB;
        if (body) {
            return { x: body.position.x + (pt?.x || 0), y: body.position.y + (pt?.y || 0) };
        }
        else if (pt) {
            return { x: pt.x, y: pt.y };
        }
        return null;
    };
    const getChainConstraintsNearPoint = (mousePos: {
        x: number;
        y: number;
    }, world: Matter.World, threshold: number = 5): Matter.Constraint[] => {
        const allConstraints = Matter.Composite.allConstraints(world);
        return allConstraints.filter(constraint => {
            if (!constraint.label || !constraint.label.startsWith("chain"))
                return false;
            const pA = getConstraintEndpoint(constraint, "A");
            const pB = getConstraintEndpoint(constraint, "B");
            if (!pA || !pB)
                return false;
            const dist = distancePointToLineSegment(mousePos, pA, pB);
            return dist <= threshold;
        });
    };
    const createPhysicsBody = (points: Matter.Vector[], myGenerated: boolean, collisionCategory: number, groupNumber: number, customId?: string) => {
        if (currentLevelRef.current === 8 || currentLevelRef.current === 9) {
            const cx = points.length
                ? points.reduce((sum, p) => sum + p.x, 0) / points.length
                : CANVAS_WIDTH / 2;
            const cy = points.length
                ? points.reduce((sum, p) => sum + p.y, 0) / points.length
                : CANVAS_HEIGHT / 2;
            const square = Matter.Bodies.rectangle(cx, cy, 80, 80, {
                render: {
                    fillStyle: 'rgba(0,0,0,0)',
                    strokeStyle: '#1d4ed8',
                    lineWidth: 1,
                },
                isStatic: false,
                label: customId || `square_${Date.now()}`,
                collisionFilter: {
                    group: groupNumber,
                    category: collisionCategory,
                    mask: collisionCategory === 0x0001
                        ? 0xFFFF
                        : (0xFFFF & ~collisionCategory),
                },
            });
            return { body: square, nailsInShape: [] };
        }
        if (points.length < 3)
            return null;
        const simplified = points.filter((pt, i) => {
            if (i === 0 || i === points.length - 1)
                return true;
            const prev = points[i - 1];
            return Math.hypot(pt.x - prev.x, pt.y - prev.y) > 2;
        });
        const nailsInShape = nailsRef.current.filter(nail => Matter.Bounds.overlaps(Matter.Bounds.create(simplified), nail.bounds));
        if (tool === 'pin') {
            const cx = simplified.reduce((s, p) => s + p.x, 0) / simplified.length;
            const cy = simplified.reduce((s, p) => s + p.y, 0) / simplified.length;
            const radius = Math.max(...simplified.map(p => Math.hypot(p.x - cx, p.y - cy)));
            const targetBody = Matter.Composite.allBodies(engineRef.current.world)
                .find(b => Matter.Bounds.contains(b.bounds, { x: cx, y: cy }));
            if (!targetBody)
                return null;
            const nail = Matter.Bodies.circle(cx, cy, radius, {
                isStatic: targetBody.isStatic,
                render: {
                    fillStyle: 'rgba(0,0,0,0)',
                    strokeStyle: '#ef4444',
                    lineWidth: 2,
                },
                label: customId || `nail_${Date.now()}`,
            });
            return nail;
        }
        const centroidX = simplified.reduce((s, v) => s + v.x, 0) / simplified.length;
        const centroidY = simplified.reduce((s, v) => s + v.y, 0) / simplified.length;
        const verts = simplified.map(v => ({
            x: v.x - centroidX,
            y: v.y - centroidY,
        }));
        const bodyOptions = {
            render: {
                fillStyle: 'rgba(0,0,0,0)',
                strokeStyle: '#1d4ed8',
                lineWidth: 1,
            },
            isStatic: false,
            friction: 0.8,
            restitution: 0.2,
            density: 0.005,
            frictionAir: 0.02,
            label: customId || `custom_${Date.now()}`,
            collisionFilter: {
                group: groupNumber,
                category: collisionCategory,
                mask: collisionCategory === 0x0001
                    ? 0xFFFF
                    : (0xFFFF & ~collisionCategory),
            },
        };
        const body = Matter.Bodies.fromVertices(centroidX, centroidY, [verts], bodyOptions);
        if (currentLevelRef.current === 11 && nailsInShape.length > 0) {
            const nail = nailsInShape[0];
            body.collisionFilter = {
                category: nail.collisionFilter.category,
                mask: 0x0001,
                group: nail.collisionFilter.group,
            };
        }
        if (nailsInShape.length > 0) {
            const nf = nailsInShape[0].collisionFilter;
            const nailGroup = nf.group ?? 0;
            const nailCat = nf.category ?? 0x0001;
            const nailMask = nf.mask ?? nailCat;
            body.collisionFilter.group = nailGroup;
            body.collisionFilter.category = nailCat;
            body.collisionFilter.mask = nailMask | nailCat;
        }
        return { body, nailsInShape };
    };
    // ---------------------------------------------------------------------------
    // Mouse / tool handlers
    // ---------------------------------------------------------------------------
    const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (tool === 'push' && pushTimer > 0) {
            if (currentLevelRef.current === 12) {
                showPopup(`해당 스테이지에서는 밀기를 한번 밖에 사용 못 합니다. 다시 밀려면 초기화하세요.`);
            }
            else {
                showPopup(`밀기 대기 중: ${pushTimer}초 남음`);
            }
            return;
        }
        if ((tool === 'pen' || tool === 'eraser') && drawLock) {
            return;
        }
        if (tool === 'pin' && currentLevel === 11) {
            return;
        }
        if (tool === 'pin' && currentTurn === p1) {
            const rect = canvasRef.current!.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;
            const bodies = Matter.Composite.allBodies(engineRef.current.world);
            const targetBody = bodies.find(b => Matter.Bounds.contains(b.bounds, { x, y }));
            if (targetBody?.label === 'ball') {
                return;
            }
            if (!targetBody) {
                return;
            }
            const FIXED_RADIUS = 10;
            const customId = `nail_${Date.now()}`;
            socket.emit('drawPin', {
                customId,
                centerX: x,
                centerY: y,
                radius: FIXED_RADIUS,
                category: 0x0002,
                groupNumber: 0,
                playerId: p1,
                currentLevel,
            });
            socket.emit('changeTurn', { nextPlayerId: p2, currentLevel });
            return;
        }
        let rect;
        if (!canvasRef.current)
            return;
        rect = canvasRef.current.getBoundingClientRect();
        const point = {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
        };
        if (tool === 'chain') {
            const bodies = Matter.Query.point(Matter.Composite.allBodies(engineRef.current.world), point);
            const pin = bodies.find(body => body.label.startsWith('nail'));
            if (pin) {
                setSelectedPins(prevPins => {
                    if (prevPins.includes(pin))
                        return [...prevPins];
                    const newPins = [...prevPins, pin];
                    if (newPins.length === 2) {
                        if (chainEmittedRef.current) {
                            return [];
                        }
                        const [pinA, pinB] = newPins;
                        const customId = `chain_${Date.now()}`;
                        socket.emit('createChain', {
                            playerId: p1,
                            customId,
                            pinAId: pinA.label,
                            pinBId: pinB.label,
                            stiffness: 0.0001,
                            damping: 0.00001,
                            length: Matter.Vector.magnitude(Matter.Vector.sub(pinB.position, pinA.position)) * 1.1,
                            currentLevel,
                        });
                        socket.emit('changeTurn', { nextPlayerId: p2, currentLevel });
                        chainEmittedRef.current = true;
                        setTimeout(() => {
                            chainEmittedRef.current = false;
                        }, 500);
                        return [];
                    }
                    return newPins;
                });
            }
            return;
        }
        if (tool === 'eraser') {
            if (currentTurn === p2)
                return;
            const mousePosition = { x: point.x, y: point.y };
            const bodiesAtPoint = Matter.Query.point(Matter.Composite.allBodies(engineRef.current.world), mousePosition);
            const nailBodies = bodiesAtPoint.filter(b => b.label.startsWith('nail_'));
            if (nailBodies.length > 0) {
                const customId = nailBodies[0].label!;
                socket.emit('erase', {
                    customId,
                    playerId: p1,
                    currentLevel,
                    isFall: false
                });
                socket.emit('changeTurn', { nextPlayerId: p2, currentLevel });
                return;
            }
            const erodable = bodiesAtPoint.filter(body => !body.isStatic &&
                !staticObjects.includes(body.label));
            const nearChains = getChainConstraintsNearPoint(mousePosition, engineRef.current.world, 5);
            if (nearChains.length > 0) {
                const customId = nearChains[0].label!;
                if (customId.startsWith('chain')) {
                    socket.emit('erase', {
                        customId,
                        playerId: p1,
                        currentLevel,
                        isRelease: false,
                    });
                    socket.emit('changeTurn', { nextPlayerId: p2, currentLevel });
                }
                return;
            }
            for (const body of erodable) {
                const customId = body.label!;
                socket.emit('erase', {
                    customId,
                    playerId: p1,
                    currentLevel,
                });
                socket.emit('changeTurn', { nextPlayerId: p2, currentLevel });
                break;
            }
            return;
        }
        if (tool === 'push' && ballRef.current) {
            if (pushTimer > 0)
                return;
            if (currentTurn === p2)
                return;
            const ball = ballRef.current;
            const ballX = ball.position.x;
            const clickOffsetX = point.x - ballX;
            let force = clickOffsetX < 0 ? { x: 0.007, y: 0 } : { x: -0.007, y: 0 };
            if (currentLevelRef.current === 12) {
                force = clickOffsetX < 0 ? { x: 0.0535, y: 0 } : { x: -0.0535, y: 0 };
            }
            socket.emit('push', {
                force,
                playerId: p1,
                currentLevel
            });
            // push 턴 전환은 서버가 실제로 push를 승인한 뒤 updateTurn으로 내려준다.
            setPushTimer(PUSH_COOLDOWN_SECONDS);
        }
        if (currentTurn === p1) {
            setIsDrawing(true);
            setDrawPoints([point]);
        }
    };
    const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
        let rect;
        if (!canvasRef.current)
            return;
        rect = canvasRef.current.getBoundingClientRect();
        let point = {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
        };
        const now = performance.now();
        if (now - lastMouseEmitRef.current >= MOUSE_MOVE_EMIT_INTERVAL_MS) {
            lastMouseEmitRef.current = now;
            socket.emit('mouseMove', { x: point.x, y: point.y, playerId: p1 });
        }
        if (!isDrawing || tool === 'eraser')
            return;
        point = {
            x: Math.max(0, Math.min(point.x, rect.width)),
            y: Math.max(0, Math.min(point.y, rect.height)),
        };
        const lastPoint = drawPoints[drawPoints.length - 1];
        const dist = Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y);
        if (dist > 5) {
            setDrawPoints(prev => [...prev, point]);
        }
    };
    const handleMouseUp = () => {
        if (!isDrawing) {
            setDrawPoints([]);
            return;
        }
        if (tool === 'pen' && currentTurn === p1) {
            if (currentLevel === 8 || currentLevel === 20 || currentLevelRef.current === 9) {
                const cx = drawPoints.length
                    ? drawPoints.reduce((sum, p) => sum + p.x, 0) / drawPoints.length
                    : CANVAS_WIDTH / 2;
                const cy = drawPoints.length
                    ? drawPoints.reduce((sum, p) => sum + p.y, 0) / drawPoints.length
                    : CANVAS_HEIGHT / 2;
                const customId = `square_${Date.now()}`;
                const square = Matter.Bodies.rectangle(cx, cy, 80, 80, {
                    density: currentLevel === 20 ? 1 : 0.001,
                    render: {
                        fillStyle: 'rgba(0,0,0,0)',
                        strokeStyle: '#1d4ed8',
                        lineWidth: 1,
                    },
                    collisionFilter: { group: 0, category: 0x0001, mask: 0xFFFF },
                    label: customId,
                });
                Matter.World.add(engineRef.current.world, square);
                socket.emit('drawShape', {
                    playerId: p1,
                    customId,
                    currentLevel,
                    collisionCategory: square.collisionFilter.category,
                    groupNumber: square.collisionFilter.group,
                    centerX: cx,
                    centerY: cy,
                    density: square.density,
                });
                socket.emit('changeTurn', { nextPlayerId: p2, currentLevel });
                setIsDrawing(false);
                setDrawPoints([]);
                return;
            }
            const result = createPhysicsBody(drawPoints, true, 0x0001, 0);
            if (result && 'body' in result) {
                const { body, nailsInShape } = result;
                Matter.World.add(engineRef.current.world, body);
                nailsInShape.forEach(nail => {
                    const ct = Matter.Constraint.create({
                        bodyA: body,
                        pointA: {
                            x: nail.position.x - body.position.x,
                            y: nail.position.y - body.position.y,
                        },
                        bodyB: nail,
                        pointB: { x: 0, y: 0 },
                        stiffness: 1,
                        length: 0,
                        render: { visible: false },
                        collideConnected: false,
                    });
                    Matter.World.add(engineRef.current.world, ct);
                });
                socket.emit('drawShape', {
                    playerId: p1,
                    customId: body.label,
                    currentLevel,
                    collisionCategory: body.collisionFilter.category,
                    groupNumber: body.collisionFilter.group,
                    points: drawPoints,
                });
                socket.emit('changeTurn', { nextPlayerId: p2, currentLevel });
            }
            setIsDrawing(false);
            setDrawPoints([]);
            return;
        }
        setIsDrawing(false);
        setDrawPoints([]);
    };
    const handleToolChange = (newTool: Tool) => {
        if (isToolForbidden(newTool, currentLevel)) {
            showPopup('이 레벨에서는 이 도구를 사용할 수 없습니다.');
            return;
        }
        if (currentTurn === p2) {
            showPopup('지금은 차례가 아닙니다.');
            return;
        }
        setTool(newTool);
        setIsDrawing(false);
        setDrawPoints([]);
        setSelectedPins([]);
        socket.emit('changeTool', { tool: newTool, playerId: p1, currentLevel });
    };
    const handleLevelChange = (direction: 'prev' | 'next') => {
        if (direction === 'next') {
            if (currentLevel < TOTAL_LEVELS) {
                const newLevel = currentLevel + 1;
                socket.emit('changeLevel', { level: newLevel, currentLevel, direction, playerId: p1 });
            }
            else {
            }
        }
        else {
            if (currentLevel > 1) {
                const newLevel = currentLevel - 1;
                socket.emit('changeLevel', { type: 'move_prev_level', level: newLevel, direction, playerId: p1, currentLevel, newLevel });
            }
            else {
            }
        }
    };
    const handleNextLevel = () => {
        if (currentLevel < TOTAL_LEVELS) {
            const newLevel = currentLevel + 1;
            setGameEnded(false);
            socket.emit('changeLevel', { level: newLevel, playerId: p1 });
        }
        else {
            setGameEnded(false);
        }
    };
    const resetLevel = () => {
        socket.emit('resetLevel', { playerId: p1, level: currentLevel });
    };
    // ---------------------------------------------------------------------------
    // Render
    // ---------------------------------------------------------------------------
    const disabledByLevel = [7, 8, 9, 10, 11].includes(currentLevel);
    const disabledByTimer = pushTimer > 0;
    const rows = Math.ceil(TOTAL_LEVELS / 10);
    const showPopup = (msg: string) => {
        setPopupMessage(msg);
        clearTimeout((window as any)._popupTimeout);
        (window as any)._popupTimeout = setTimeout(() => setPopupMessage(null), 2000);
    };
    return (<div className="relative flex flex-col items-center gap-2">
        {popupMessage && (<div className="
            absolute
            top-1/2 left-1/2
            transform -translate-x-1/2 -translate-y-1/2
            bg-black bg-opacity-75
            text-white
            px-4 py-2
            rounded-md
            z-50
          ">
        {popupMessage}
      </div>)}
    
    
    
    <h1 className="w-full text-2xl font-bold mb-4 text-center tracking-wide">
      스테이지를 깰 때 물체를{' '}
      <span className="text-red-500 font-bold">가장 적게</span>{' '}
      사용하여 해결할수록{' '}
      <span className="text-red-500 font-bold">높은 점수</span>가 주어집니다.
      <br />
      <span className="block text-xl mt-1 tracking-wide">
        (*물체에 핀은 포함이고 지우개와 밀기 해당 안됨)
        <br />
        손으로 얼굴 가리지 말아주세요. 잘 협동할 수 없어요!
      </span>
    </h1>

      
     <div className="mt-2 p-2 border border-gray-300 rounded overflow-x-auto">
      <h3 className="text-lg font-bold mb-2">스테이지 상태</h3>
      <div className="flex flex-col gap-2">
        {Array.from({ length: rows }).map((_, rowIndex) => {
            const base = rowIndex * 10;
            return (<table key={rowIndex} className="w-full table-fixed border-collapse">
              <thead>
                <tr>
                  <th className="border p-1">스테이지</th>
                  {Array.from({ length: 10 }).map((__, i) => {
                    const lv = base + i + 1;
                    return (<th key={i} className="border p-1 text-center">
                        {lv <= TOTAL_LEVELS ? lv : ''}
                      </th>);
                })}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th className="border p-1">상태</th>
                  {Array.from({ length: 10 }).map((__, i) => {
                    const lv = base + i + 1;
                    if (lv <= TOTAL_LEVELS) {
                        const cleared = completedLevels.includes(lv);
                        return (<td key={i} className={`border p-1 text-center font-bold text-white ${cleared ? 'bg-green-500' : 'bg-red-500'}`}>
                          {cleared ? '완료' : '미완료'}
                        </td>);
                    }
                    else {
                        return <td key={i} className="border p-1">&nbsp;</td>;
                    }
                })}
                </tr>
              </tbody>
            </table>);
        })}
      </div>
    </div>


        <div className="flex gap-4 mb-4">
          
          <button onClick={() => resetLevel()} className="p-2 rounded bg-gray-200">
            <RefreshCw size={24}/>
          </button>
          <button onClick={() => handleToolChange('pen')} className={`relative p-2 rounded 
              ${tool === 'pen' ? 'bg-blue-500 text-white' : 'bg-gray-200'}
              ${(currentLevel === 4 || currentLevel === 5 || currentLevel === 6 || currentLevel === 12) ? 'opacity-50 cursor-not-allowed' : ''}
              `}>
            {(currentLevel === 4 || currentLevel === 5 || currentLevel === 6 || currentLevel === 12) && (<X size={48} className="absolute inset-0 m-auto text-red-500 pointer-events-none"/>)}
            <Pen size={24}/>
          </button>
          <button onClick={() => handleToolChange('eraser')} className={`relative p-2 rounded 
              ${tool === 'eraser' ? 'bg-blue-500 text-white' : 'bg-gray-200'}
              ${(currentLevel === 4 || currentLevel === 5 || currentLevel === 6 || currentLevel === 12) ? 'opacity-50 cursor-not-allowed' : ''}
              `}>
            <Eraser size={24}/>
            {(currentLevel === 4 || currentLevel === 5 || currentLevel === 6 || currentLevel === 12) && (<X size={48} className="absolute inset-0 m-auto text-red-500 pointer-events-none"/>)}
          </button>
          <button onClick={() => handleToolChange('pin')} className={`
              relative
              p-2 rounded
              ${tool === 'pin' ? 'bg-blue-500 text-white' : 'bg-gray-200'}
              ${(currentLevel === 11 ||
            currentLevel === 4 ||
            currentLevel === 5 ||
            currentLevel === 6 ||
            currentLevel === 7 ||
            currentLevel === 8 ||
            currentLevel === 9 ||
            currentLevel === 10) ? 'opacity-50 cursor-not-allowed' : ''}
            `}>
            {(currentLevel === 11 ||
            currentLevel === 4 ||
            currentLevel === 5 ||
            currentLevel === 6 ||
            currentLevel === 7 ||
            currentLevel === 8 ||
            currentLevel === 9 ||
            currentLevel === 10) && (<X size={48} className="absolute inset-0 m-auto text-red-500 pointer-events-none"/>)}
            <Pin size={24}/>
          </button>

          
          
          <button onClick={() => handleToolChange('push')} className={`
                relative p-2 rounded
                ${tool === 'push' && !disabledByTimer ? 'bg-blue-500 text-white' : 'bg-gray-200'}
                ${(disabledByLevel || disabledByTimer) ? 'opacity-50' : ''}
              `} style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
            overflow: 'hidden'
        }}>
            
            <Circle size={20} style={{ position: 'absolute', left: '6px', zIndex: 1 }}/>
            
            <Hand size={22} style={{ position: 'relative', left: '8px', zIndex: 2, transform: 'rotate(-20deg)' }}/>
            {(currentLevel === 7 || currentLevel === 8 || currentLevel === 9 || currentLevel === 10 || currentLevel === 11) && (<X size={48} className="absolute inset-0 m-auto text-red-500 pointer-events-none"/>)}
          </button>
          {pushTimer > 0 && (<div className="flex items-center gap-2">
        <span className="font-medium">밀기 타이머</span>
        <div className="w-24 h-2 bg-gray-300 rounded overflow-hidden">
          <div className="h-2 bg-blue-500 transition-width duration-500" style={{ width: `${(pushTimer / PUSH_COOLDOWN_SECONDS) * 100}%` }}/>
        </div>
      </div>)}
          
          {currentLevelRef.current === 11 && (<>
            <button onClick={() => {
                const newIndex = ((hingePosIndex + 2) % 3) as 0 | 1 | 2;
                setHingePosIndex(newIndex);
                setResetTrigger(t => !t);
                socket.emit('changeHingePosition', {
                    level: currentLevel,
                    hingePosIndex: newIndex,
                    playerId: p1,
                  dir: 'prev',
                });
                resetLevel();
            }} className="p-2 rounded bg-gray-200 hover:bg-gray-300" aria-label="이전 힌지 위치">
              <ChevronLeft size={24}/>
            </button>
            <button onClick={() => {
                const newIndex = ((hingePosIndex + 1) % 3) as 0 | 1 | 2;
                setHingePosIndex(newIndex);
                setResetTrigger(t => !t);
                socket.emit('changeHingePosition', {
                    level: currentLevel,
                    hingePosIndex: newIndex,
                    playerId: p1,
                  dir: 'next',
                });
                resetLevel();
            }} className="p-2 rounded bg-gray-200 hover:bg-gray-300" aria-label="다음 힌지 위치">
              <ChevronRight size={24}/>
            </button>
          </>)}

        {(currentLevel === 9 || currentLevel === 10) && (<div className="flex gap-2 items-center">
            <button onClick={() => moveFulcrum("left")} className="p-2 rounded bg-gray-200 hover:bg-gray-300" aria-label="지렛대 중심 왼쪽">
              <ChevronLeft size={24}/>
            </button>
            <span className="font-medium">지렛대 중심 재설정</span>
            <button onClick={() => moveFulcrum("right")} className="p-2 rounded bg-gray-200 hover:bg-gray-300" aria-label="지렛대 중심 오른쪽">
              <ChevronRight size={24}/>
            </button>
          </div>)}
        </div>

        <div className="flex items-center justify-between gap-4">
          <h2 className={`text-lg font-bold ${currentTurn === 'player1' ? 'text-blue-500' : 'text-red-500'}`}>
            {currentTurn === 'player1' ? "플레이어1 차례" : "플레이어2 차례"}
          </h2>
        </div>
        
        <div className="relative">
          
            <canvas ref={canvasRef} width={CANVAS_WIDTH} height={CANVAS_HEIGHT} onMouseDown={handleMouseDown} onMouseMove={handleMouseMove} onMouseUp={handleMouseUp} onMouseLeave={handleMouseUp} className="border border-gray-300 rounded-lg shadow-lg" style={{ cursor: tool === 'eraser' ? 'crosshair' : 'default' }}/>
          
          <div className="absolute top-4 left-4 right-4 z-20 flex justify-between items-start gap-4">
            
            <div className="bg-black bg-opacity-50 text-white px-3 py-1 rounded-md font-semibold">
              {levelTitles[currentLevel] || '맵 제목 없음'}
            </div>

            
            {map_constraints[currentLevel] && (<div className="bg-black bg-opacity-50 text-white px-3 py-1 rounded-md font-semibold text-right">
                {map_constraints[currentLevel]}
              </div>)}
          </div>
          
          <canvas ref={cursorCanvasRef} width={CANVAS_WIDTH} height={CANVAS_HEIGHT} className="absolute top-0 left-0 border border-transparent pointer-events-none" style={{
            zIndex: 10,
        }}/>
          
          {isDrawing && tool === 'pen' && (<svg style={{
                position: 'absolute',
                top: 0,
                left: 0,
                pointerEvents: 'none',
            }} width={CANVAS_WIDTH} height={CANVAS_HEIGHT}>
              <path d={`M ${drawPoints.map(p => `${p.x},${p.y}`).join(' L ')}`} fill="none" stroke="#3b82f6" strokeWidth="2" strokeDasharray="4"/>
            </svg>)}

          {gameEnded && (<div className="absolute inset-0 flex items-center justify-center bg-black bg-opacity-50">
              <div className="bg-white p-8 rounded-lg shadow-xl">
                <h2 className="text-3xl font-bold text-center mb-4">레벨 클리어!</h2>
                <button onClick={() => handleNextLevel()} className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600">
                  {currentLevel < TOTAL_LEVELS ? '다음 레벨로 이동' : '확인'}
                </button>
              </div>
            </div>)}
        </div>

        <div className="flex gap-4">
          <button onClick={() => handleLevelChange('prev')} disabled={currentLevel === 1} className="p-2 rounded bg-gray-200 disabled:opacity-50">
            <ChevronLeft size={24}/>
          </button>
          <span className="py-2 px-4 bg-gray-100 rounded">스테이지 {currentLevel}</span>
          <button onClick={() => handleLevelChange('next')} disabled={currentLevel === TOTAL_LEVELS} className="p-2 rounded bg-gray-200 disabled:opacity-50">
            <ChevronRight size={24}/>
          </button>
        </div>
      </div>);
};
export default PhysicsCanvas;
